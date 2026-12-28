import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DEFAULT_BLOCKS } from '../lib/utils/defaults';

// Runs the real background worker and the real PostgREST client against a fake server, so the
// tests can see what a sync actually writes. Row-level security is modelled the way Postgres
// does it: a request without a user's token reads no rows and raises no error.

const ANON = 'test-key'; // VITE_SUPABASE_KEY in vitest.config.ts
const USER_ID = '00000000-0000-4000-8000-000000000001';
const HOUR = 3600;
let USER_TOKEN = ''; // the access token in the fake browser's saved session

interface Row {
  id?: string;
  [key: string]: unknown;
}

function jwt(expiresAt: number, n = 0): string {
  const part = (o: object): string =>
    btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: USER_ID, exp: expiresAt, n })}.sig`;
}

function fakeServer() {
  const server = {
    blocks: [] as Row[],
    settings: [] as Row[],
    refreshStatus: 0, // when set, every refresh-token call is answered with this status
    refreshes: 0,
    refreshTokens: [] as string[],
    currentRefresh: 'refresh-1', // refresh tokens rotate: only the newest one is accepted
    badTokenReads: 0, // REST calls that did not carry the user's token
    blockPosts: 0,
    anonReads: 0,
    beforeWrite: null as null | (() => void),
    afterAddUsage: null as null | (() => void),
    log: [] as string[], // the order of reads and queue calls
    applyStatus: 200, // status for rpc/apply_pending
    tzLocked: false, // the database refuses the time zone write (a lock is set)
    queued: [] as Row[], // rows posted to pending_changes
    tzPatches: [] as unknown[],
    usage: 0, // today's seconds in the usage table
    siteUsage: {} as Record<string, number>, // seconds per site key in site_usage, any day
    seed(): void {
      server.blocks.push(
        ...DEFAULT_BLOCKS.map((b) => ({ ...b, id: crypto.randomUUID(), user_id: USER_ID }))
      );
      server.settings.push({ user_id: USER_ID, daily_limit_minutes: 80, budget_sites: [] });
    },
    targets(): string[] {
      return server.blocks.map((b) => b.target as string);
    }
  };

  const reply = (status: number, body: unknown): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' }
    });

  const handler = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const req = new Request(input, init);
    const { pathname } = new URL(req.url);
    const token = (req.headers.get('authorization') || '').replace('Bearer ', '');
    const asUser = token !== '' && token !== ANON;

    if (pathname === '/auth/v1/token') {
      server.refreshes++;
      const { refresh_token } = (await req.json()) as { refresh_token: string };
      server.refreshTokens.push(refresh_token);
      if (server.refreshStatus) return reply(server.refreshStatus, { msg: 'refresh failed' });
      if (refresh_token !== server.currentRefresh)
        return reply(400, { error: 'invalid_grant', msg: 'refresh token already used' });
      server.currentRefresh = `refresh-${server.refreshes + 1}`;
      USER_TOKEN = jwt(Math.floor(Date.now() / 1000) + HOUR, server.refreshes);
      return reply(200, {
        access_token: USER_TOKEN,
        refresh_token: server.currentRefresh,
        expires_in: HOUR,
        user: { id: USER_ID, email: 'test@example.com' }
      });
    }

    if (token !== USER_TOKEN) server.badTokenReads++;

    const table = pathname.replace('/rest/v1/', '');

    if (table === 'rpc/add_usage' && asUser) {
      const { p_seconds } = (await req.json()) as { p_seconds: number };
      server.usage += p_seconds;
      server.afterAddUsage?.();
      server.afterAddUsage = null;
      return reply(200, server.usage);
    }
    if (table === 'rpc/add_site_usage' && asUser) {
      const { p_site, p_seconds } = (await req.json()) as { p_site: string; p_seconds: number };
      server.siteUsage[p_site] = (server.siteUsage[p_site] || 0) + p_seconds;
      return reply(200, null);
    }
    if (table === 'rpc/apply_pending') {
      server.log.push('apply_pending');
      if (server.applyStatus !== 200) return reply(server.applyStatus, { message: 'not found' });
      return reply(200, 0);
    }
    if (table === 'rpc/phone_open_seconds') return reply(200, []);
    if (table === 'pending_changes') {
      if (req.method === 'POST') {
        server.queued.push((await req.json()) as Row);
        return reply(201, []);
      }
      return reply(200, server.queued);
    }

    if (table === 'usage' && req.method === 'GET') {
      return reply(200, asUser && server.usage ? [{ seconds: server.usage }] : []);
    }
    const rows = table === 'blocks' ? server.blocks : table === 'settings' ? server.settings : [];

    if (req.method === 'GET') {
      if (table === 'blocks' || table === 'settings') server.log.push(`read ${table}`);
      if (!asUser && (table === 'blocks' || table === 'settings')) server.anonReads++;
      return reply(200, asUser ? rows : []);
    }

    if (req.method === 'POST') {
      server.beforeWrite?.();
      server.beforeWrite = null;
      if (!asUser) return reply(401, { code: '42501', message: 'row-level security' });
      const body = (await req.json()) as Row[];
      // settings.user_id is the primary key, so a second row for the same user is refused.
      if (table === 'settings' && server.settings.length) {
        return reply(409, { code: '23505', message: 'duplicate key' });
      }
      if (table === 'blocks') server.blockPosts++;
      const added = body.map((r) => ({ ...r, id: crypto.randomUUID(), user_id: USER_ID }));
      rows.push(...added);
      return reply(201, added);
    }

    if (req.method === 'PATCH' && table === 'settings' && server.tzLocked) {
      return reply(400, { code: 'P0001', message: 'locked: queue this change' });
    }

    if (req.method === 'PATCH' && table === 'settings') {
      const body = (await req.json()) as Row;
      server.tzPatches.push(body);
      Object.assign(server.settings[0], body);
      return reply(200, []);
    }

    return reply(200, []);
  };

  return { server, handler };
}

function fakeChrome() {
  const store = (initial: Record<string, unknown>) => {
    const data: Record<string, unknown> = initial;
    return {
      data,
      get: async (keys?: string | string[]) => {
        if (keys === undefined) return { ...data };
        const out: Record<string, unknown> = {};
        for (const k of [keys].flat()) if (k in data) out[k] = data[k];
        return out;
      },
      set: async (items: Record<string, unknown>) => {
        Object.assign(data, structuredClone(items));
      },
      remove: async (key: string) => {
        delete data[key];
      }
    };
  };

  const saved = {
    access_token: jwt(Math.floor(Date.now() / 1000) + HOUR),
    refresh_token: 'refresh-1',
    expires_at: Math.floor(Date.now() / 1000) + HOUR,
    user: { id: USER_ID, email: 'test@example.com' }
  };
  USER_TOKEN = saved.access_token;

  const installed: Array<() => void> = [];
  const startup: Array<() => void> = [];
  const messages: Array<(msg: unknown, sender: unknown, reply: (r: unknown) => void) => unknown> =
    [];
  const noopEvent = { addListener: () => {} };
  const alarmFns: Array<(a: { name: string }) => void> = [];
  const activated: Array<() => void> = [];

  const chrome = {
    storage: {
      local: store({ session: saved }),
      session: store({})
    },
    runtime: {
      getURL: (p: string) => `chrome-extension://sever/${p}`,
      onInstalled: { addListener: (f: () => void) => installed.push(f) },
      onStartup: { addListener: (f: () => void) => startup.push(f) },
      onMessage: { addListener: (f: (typeof messages)[number]) => messages.push(f) }
    },
    alarms: {
      get: async () => ({ name: 'tick' }),
      create: async () => {},
      clear: async () => {},
      onAlarm: { addListener: (f: (a: { name: string }) => void) => alarmFns.push(f) }
    },
    idle: {
      setDetectionInterval: () => {},
      queryState: async () => 'active',
      onStateChanged: noopEvent
    },
    tabs: {
      query: async () => [],
      update: async () => {},
      onActivated: { addListener: (f: () => void) => activated.push(f) },
      onUpdated: noopEvent,
      onRemoved: noopEvent
    },
    windows: { getLastFocused: async () => null, onFocusChanged: noopEvent },
    webNavigation: { onHistoryStateUpdated: noopEvent, onCommitted: noopEvent },
    notifications: { create: () => {}, onClicked: noopEvent, onButtonClicked: noopEvent },
    declarativeNetRequest: {
      RuleActionType: { REDIRECT: 'redirect', ALLOW: 'allow', BLOCK: 'block' },
      getDynamicRules: async () => [],
      updateDynamicRules: async () => {}
    },
    action: {
      setBadgeText: async () => {},
      setBadgeBackgroundColor: async () => {},
      setTitle: async () => {}
    }
  };

  return { chrome, installed, startup, messages, alarmFns, activated };
}

// A new service worker: everything held in memory is gone, chrome.storage and the database stay.
async function bootWorker(c: ReturnType<typeof fakeChrome>): Promise<void> {
  c.installed.length = 0;
  c.startup.length = 0;
  c.messages.length = 0;
  c.alarmFns.length = 0;
  c.activated.length = 0;
  vi.resetModules();
  await import('./background');
}

// Lets everything the worker has queued so far finish. getTimeLeft goes through the same queue
// as syncs but doesn't start one.
const settled = (c: ReturnType<typeof fakeChrome>): Promise<unknown> =>
  new Promise((resolve) => c.messages[0]({ type: 'getTimeLeft' }, {}, resolve));

// What reloading the extension at chrome://extensions does.
async function reloadExtension(c: ReturnType<typeof fakeChrome>): Promise<void> {
  await bootWorker(c);
  c.installed.forEach((f) => f());
  await settled(c);
}

// What opening Chrome does.
async function startBrowser(c: ReturnType<typeof fakeChrome>): Promise<void> {
  await bootWorker(c);
  c.startup.forEach((f) => f());
  await settled(c);
}

// Makes the saved access token one that is about to run out, so the next request refreshes it.
function expireSession(c: ReturnType<typeof fakeChrome>): void {
  const s = c.chrome.storage.local.data.session as { expires_at: number };
  s.expires_at = Math.floor(Date.now() / 1000) + 10;
}

describe('seeding the starting blocks', () => {
  let c: ReturnType<typeof fakeChrome>;
  let f: ReturnType<typeof fakeServer>;

  beforeEach(() => {
    c = fakeChrome();
    f = fakeServer();
    vi.stubGlobal('chrome', c.chrome);
    vi.stubGlobal('fetch', vi.fn(f.handler));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('copies them once on the first sign-in, however often the extension reloads', async () => {
    for (let i = 0; i < 3; i++) await reloadExtension(c);

    expect(f.server.targets().sort()).toEqual(DEFAULT_BLOCKS.map((b) => b.target).sort());
    expect(f.server.settings).toHaveLength(1);
    expect(c.chrome.storage.local.data.lastError).toBeNull();
  });

  it('adds nothing when the extension reloads or Chrome starts with blocks already saved', async () => {
    f.server.seed();
    await reloadExtension(c);
    await reloadExtension(c);
    await startBrowser(c);

    expect(f.server.blockPosts).toBe(0);
    expect(f.server.blocks).toHaveLength(DEFAULT_BLOCKS.length);
    expect(f.server.anonReads).toBe(0);
    expect(f.server.badTokenReads).toBe(0);
  });

  it('adds nothing when the auth server fails during the reads of a new worker', async () => {
    f.server.seed();
    expireSession(c); // every read in sync() has to refresh first, and the refresh fails
    f.server.refreshStatus = 503;
    await reloadExtension(c);

    expect(f.server.blockPosts).toBe(0);
    expect(f.server.blocks).toHaveLength(DEFAULT_BLOCKS.length);
    expect(f.server.anonReads).toBe(0);
    expect(c.chrome.storage.local.data.lastError).toContain('Could not refresh the session');
  });

  it('leaves the cached blocks alone when that happens, and recovers on the next sync', async () => {
    f.server.seed();
    await reloadExtension(c);
    const before = c.chrome.storage.local.data.cache;

    expireSession(c);
    f.server.refreshStatus = 503;
    await reloadExtension(c);
    expect(c.chrome.storage.local.data.cache).toEqual(before);
    expect(c.chrome.storage.local.data.session).toBeTruthy();

    f.server.refreshStatus = 0;
    await reloadExtension(c);
    expect(c.chrome.storage.local.data.lastError).toBeNull();
    expect(f.server.blocks).toHaveLength(DEFAULT_BLOCKS.length);
  });

  it('refreshes an expired session, saves it and uses the new token', async () => {
    f.server.seed();
    expireSession(c);
    await reloadExtension(c);

    const saved = c.chrome.storage.local.data.session as {
      access_token: string;
      refresh_token: string;
      expires_at: number;
    };
    expect(f.server.refreshes).toBe(1); // the parallel reads in sync() share one refresh
    expect(f.server.refreshTokens[0]).toBe('refresh-1');
    expect(saved.access_token).toBe(USER_TOKEN);
    expect(f.server.badTokenReads).toBe(0); // every read after the refresh used the new token
    expect(saved.refresh_token).not.toBe('refresh-1');
    expect(saved.expires_at).toBeGreaterThan(Math.floor(Date.now() / 1000) + HOUR - 60);
    expect(c.chrome.storage.local.data.lastError).toBeNull();
    expect(f.server.anonReads).toBe(0);
    expect(f.server.blockPosts).toBe(0);
  });

  it('removes the session when the refresh is answered with 400', async () => {
    f.server.seed();
    expireSession(c);
    f.server.refreshStatus = 400;
    await reloadExtension(c);

    expect(c.chrome.storage.local.data.session).toBeUndefined();
    expect(f.server.blockPosts).toBe(0);
    expect(f.server.anonReads).toBe(0);
    expect(f.server.blocks).toHaveLength(DEFAULT_BLOCKS.length);
  });

  it('keeps the session and fails the sync when the refresh is answered with 503', async () => {
    f.server.seed();
    expireSession(c);
    f.server.refreshStatus = 503;
    await reloadExtension(c);

    expect(c.chrome.storage.local.data.session).toBeTruthy();
    expect(c.chrome.storage.local.data.lastError).toBeTruthy();
    expect(f.server.blockPosts).toBe(0);
    expect(f.server.anonReads).toBe(0);
  });

  it('adds nothing when another profile seeds between the reads and the writes', async () => {
    f.server.beforeWrite = () => f.server.seed();
    await reloadExtension(c);

    expect(f.server.blockPosts).toBe(0);
    expect(f.server.blocks).toHaveLength(DEFAULT_BLOCKS.length);

    // The next sync picks up what the other profile wrote.
    await reloadExtension(c);
    expect(c.chrome.storage.local.data.lastError).toBeNull();
    expect((c.chrome.storage.local.data.cache as { blocks: Row[] }).blocks).toHaveLength(
      DEFAULT_BLOCKS.length
    );
  });
});

describe('time left across a sync', () => {
  let c: ReturnType<typeof fakeChrome>;
  let f: ReturnType<typeof fakeServer>;

  beforeEach(() => {
    c = fakeChrome();
    f = fakeServer();
    vi.stubGlobal('chrome', c.chrome);
    vi.stubGlobal('fetch', vi.fn(f.handler));
    vi.stubGlobal('WebSocket', class {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const timeLeft = async (): Promise<number> =>
    ((await settled(c)) as { remaining: number }).remaining;

  it('stays the same when a sync uploads the time counted so far', async () => {
    f.server.seed();
    await reloadExtension(c);
    const day = (c.chrome.storage.local.data.cache as { usage: { day: string } }).usage.day;
    c.chrome.storage.local.data.pendingUsage = { [day]: 300 };
    const before = await timeLeft();

    await reloadExtension(c);

    expect(f.server.usage).toBe(300);
    expect(c.chrome.storage.local.data.lastError).toBeNull();
    expect((c.chrome.storage.local.data.cache as { usage: object }).usage).toEqual({
      day,
      seconds: 300,
      phone: {}
    });
    expect(await timeLeft()).toBe(before);
  });

  it('stays the same when the upload lands but a read after it fails', async () => {
    f.server.seed();
    await reloadExtension(c);
    const day = (c.chrome.storage.local.data.cache as { usage: { day: string } }).usage.day;
    c.chrome.storage.local.data.pendingUsage = { [day]: 300 };
    const before = await timeLeft();

    // After the upload the session has run out and refreshing it fails with a 503.
    f.server.afterAddUsage = () => {
      expireSession(c);
      f.server.refreshStatus = 503;
    };
    await reloadExtension(c);

    expect(f.server.usage).toBe(300);
    expect(c.chrome.storage.local.data.lastError).toBeTruthy();
    expect(await timeLeft()).toBe(before);

    // Once the server is back, the next sync takes its total without counting the 300 twice.
    f.server.refreshStatus = 0;
    await reloadExtension(c);
    expect(c.chrome.storage.local.data.lastError).toBeNull();
    expect(await timeLeft()).toBe(before);
  });
});

describe('messages to the worker', () => {
  let c: ReturnType<typeof fakeChrome>;
  let f: ReturnType<typeof fakeServer>;

  beforeEach(() => {
    c = fakeChrome();
    f = fakeServer();
    vi.stubGlobal('chrome', c.chrome);
    vi.stubGlobal('fetch', vi.fn(f.handler));
    vi.stubGlobal('WebSocket', class {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const BUDGET = 'https://news.example.com/front';
  const page = { url: 'chrome-extension://sever/src/pages/popup/index.html' };
  const script = (url: string, id = 7) => ({ tab: { id, url }, url });

  const send = (msg: object, sender: object): Promise<unknown> =>
    new Promise((resolve) => {
      const keep = c.messages[0](msg, sender, resolve);
      if (!keep) resolve(undefined);
    });

  async function boot(): Promise<void> {
    f.server.seed();
    f.server.blocks.push({ kind: 'allow', target: 'news.example.com/ok', user_id: USER_ID });
    Object.assign(f.server.settings[0], {
      budget_sites: ['news.example.com'],
      open_delay_seconds: 0
    });
    await reloadExtension(c);
  }

  it('answers checkNow and sync with ok after a refresh', async () => {
    await boot();
    for (const type of ['checkNow', 'sync']) {
      const reads = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
      expect(await send({ type }, page)).toEqual({ ok: true });
      expect((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(
        reads
      );
    }
  });

  it('shows the countdown only on a budget site whose window is running', async () => {
    await boot();
    const show = async (url: string) =>
      ((await send({ type: 'shouldShowCountdown' }, script(url))) as { show: boolean }).show;

    expect(await show(BUDGET)).toBe(false); // not opened yet
    await send({ type: 'gateStart' }, script(BUDGET));
    await send({ type: 'gatePass' }, script(BUDGET));
    expect(await show(BUDGET)).toBe(true); // its access window is running
    expect(await show('https://news.example.com/ok/page')).toBe(false); // allowed page
    expect(await show('https://x.com/settings/content_you_see')).toBe(false); // blocked page
    expect(await show('https://other.example.org/')).toBe(false); // not a budget site
  });

  it('ignores lock-in changes from a content script', async () => {
    await boot();
    const sender = script(BUDGET);
    const before = structuredClone(c.chrome.storage.local.data);

    for (const msg of [
      { type: 'focusStart', task: 'x', minutes: 25 },
      { type: 'focusPause' },
      { type: 'focusResume' },
      { type: 'focusEnd' },
      { type: 'focusSkipBreak' },
      { type: 'focusOutcome', outcome: 'done' }
    ]) {
      expect(await send(msg, sender)).toBeUndefined();
    }
    await settled(c);
    expect(c.chrome.storage.local.data).toEqual(before);

    // The same message from the extension's own page does start a session.
    expect(await send({ type: 'focusStart', task: 'x', minutes: 25 }, page)).toEqual({ ok: true });
    expect(c.chrome.storage.local.data.focus).toBeTruthy();
  });

  it('still tells a content script whether it is the audio tab', async () => {
    await boot();
    expect(await send({ type: 'focusTab' }, script(BUDGET))).toEqual({ audio: false });
  });
});

describe('minimize YouTube', () => {
  let c: ReturnType<typeof fakeChrome>;
  let f: ReturnType<typeof fakeServer>;
  const YT_RULE = /youtube\\\.com\/\(feed\|shorts/;

  beforeEach(() => {
    c = fakeChrome();
    f = fakeServer();
    vi.stubGlobal('chrome', c.chrome);
    vi.stubGlobal('fetch', vi.fn(f.handler));
    vi.stubGlobal('WebSocket', class {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // Boots the worker at the given hour today and returns the rules it set.
  async function rulesAt(hour: number): Promise<chrome.declarativeNetRequest.Rule[]> {
    const d = new Date();
    d.setHours(hour, 0, 0, 0);
    vi.useFakeTimers({ toFake: ['Date'], now: d });
    f.server.seed();
    f.server.settings[0].yt_minimize_schedule = {
      start: '21:00',
      end: '12:00',
      days: [0, 1, 2, 3, 4, 5, 6]
    };
    const update = vi.spyOn(c.chrome.declarativeNetRequest, 'updateDynamicRules');
    await reloadExtension(c);
    const calls = update.mock.calls as unknown as [
      { addRules: chrome.declarativeNetRequest.Rule[] }
    ][];
    return calls.at(-1)?.[0].addRules ?? [];
  }

  const ytRule = (rules: chrome.declarativeNetRequest.Rule[]) =>
    rules.find((r) => YT_RULE.test(r.condition.regexFilter || ''));

  it('closes YouTube feeds and Shorts inside the schedule and tells the pages', async () => {
    const rule = ytRule(await rulesAt(22));
    expect(rule?.action.redirect?.extensionPath).toBe('/src/pages/blocked/index.html?yt=1');
    expect(c.chrome.storage.local.data.ytMinimize).toBe(true);
  });

  it("always allows LinkedIn's outbound link pages in Chrome's blocker", async () => {
    const allows = (await rulesAt(22)).filter((r) => r.action.type === 'allow');
    const hit = (url: string) =>
      allows.some((r) => new RegExp(r.condition.regexFilter || '^$').test(url));
    expect(hit('https://www.linkedin.com/safety/go/?url=https%3A%2F%2Fjobs.example.com')).toBe(
      true
    );
    expect(hit('https://www.linkedin.com/redir/redirect?url=https%3A%2F%2Fa.com')).toBe(true);
    expect(hit('https://www.linkedin.com/feed/')).toBe(false);
  });

  it('sets the built-in blocklist and SafeSearch rules below allow rules', async () => {
    const rules = await rulesAt(15);
    const strict = rules.filter((r) => r.action.redirect?.extensionPath?.endsWith('?strict=1'));
    expect(strict).toHaveLength(2);
    expect(strict.some((r) => r.condition.requestDomains?.includes('twimg.com'))).toBe(true);
    const safe = rules.filter((r) => r.action.redirect?.transform?.queryTransform);
    expect(safe.length).toBeGreaterThan(0);
    for (const r of [...strict, ...safe]) expect(r.priority).toBeLessThan(100);
    for (const r of safe) expect(r.priority).toBeLessThan(10);
  });

  it('leaves YouTube alone outside it', async () => {
    expect(ytRule(await rulesAt(15))).toBeUndefined();
    expect(c.chrome.storage.local.data.ytMinimize).toBe(false);
  });
});

describe('access windows', () => {
  let c: ReturnType<typeof fakeChrome>;
  let f: ReturnType<typeof fakeServer>;
  const NOON = new Date(2026, 11, 2, 12, 0, 0).getTime();
  const MIN = 60_000;
  const NEWS = 'https://news.example.com/feed';
  const CHAT = 'https://chat.example.com/inbox';
  const OTHER = 'https://other.example.org/';
  let active: { id: number; url: string } | null = null; // the tab in front
  let tabs: Array<{ id: number; url: string }> = []; // every open tab
  let redirected: Array<{ id: number; url: string }> = [];
  let rules: Array<{ action: { type: string }; condition: { requestDomains?: string[] } }> = [];
  let alarms: Array<{ name: string; when?: number }> = [];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOON);
    c = fakeChrome();
    f = fakeServer();
    active = null;
    tabs = [];
    redirected = [];
    rules = [];
    alarms = [];
    const ch = c.chrome as unknown as Record<string, Record<string, unknown>>;
    ch.windows.getLastFocused = async () => ({ id: 1, focused: true });
    ch.tabs.query = async (q: { active?: boolean }) => (q.active ? (active ? [active] : []) : tabs);
    ch.tabs.update = async (id: number, p: { url: string }) => {
      redirected.push({ id, url: p.url });
    };
    ch.declarativeNetRequest.updateDynamicRules = async (u: { addRules?: typeof rules }) => {
      rules = u.addRules || [];
    };
    ch.alarms.create = async (name: string, info: { when?: number }) => {
      alarms.push({ name, when: info?.when });
    };
    vi.stubGlobal('chrome', c.chrome);
    vi.stubGlobal('fetch', vi.fn(f.handler));
    vi.stubGlobal('WebSocket', class {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const script = (url: string, id: number) => ({ tab: { id, url }, url });
  const send = (msg: object, sender: object = {}): Promise<unknown> =>
    new Promise((resolve) => {
      const keep = c.messages[0](msg, sender, resolve);
      if (!keep) resolve(undefined);
    });
  const gate = (type: string, url: string, id: number) =>
    send({ type }, script(url, id)) as Promise<{
      gated: boolean;
      endsAt?: number;
      windowMinutes?: number;
      waitMs?: number | null;
    }>;
  const left = async (): Promise<number> =>
    ((await send({ type: 'getTimeLeft' })) as { remaining: number }).remaining;
  const show = (url: string, id: number) => {
    active = { id, url };
    if (!tabs.some((t) => t.id === id)) tabs.push({ id, url });
  };
  // Opens a site's window from a tab: Open, then the end of a wait of 0 seconds.
  async function open(url: string, id: number) {
    show(url, id);
    await gate('gateStart', url, id);
    return gate('gatePass', url, id);
  }
  // Moves the clock on and lets the worker count, sync and check, as the minute alarm does.
  async function step(ms: number): Promise<void> {
    vi.setSystemTime(Date.now() + ms);
    await send({ type: 'checkNow' });
  }

  async function boot(settings: Record<string, unknown> = {}): Promise<void> {
    f.server.seed();
    Object.assign(f.server.settings[0], {
      budget_sites: ['news.example.com', 'chat.example.com'],
      open_delay_seconds: 0,
      ...settings
    });
    await reloadExtension(c);
  }

  it('charges the whole window when the site opens, and records only the time spent', async () => {
    await boot();
    show(NEWS, 7);
    expect(await gate('gateStatus', NEWS, 7)).toMatchObject({ gated: true, windowMinutes: 5 });
    const before = await left();

    expect(await open(NEWS, 7)).toEqual({ gated: false, endsAt: NOON + 5 * MIN });
    expect(before - (await left())).toBeCloseTo(300, 0);

    for (let i = 0; i < 3; i++) await step(MIN); // 3 minutes on the site
    expect(f.server.siteUsage['news.example.com']).toBe(180);
    expect(before - (await left())).toBeCloseTo(300, 0); // the time spent came out of the hold

    // Away for the last 2 minutes: nothing more is recorded, and coming back needs no Open.
    show(OTHER, 8);
    c.activated.forEach((fn) => fn());
    await send({ type: 'getTimeLeft' }); // the switch is handled before the clock moves on
    await step(MIN);
    await step(MIN - 1000);
    expect(f.server.siteUsage['news.example.com']).toBe(180);
    expect(await gate('gateStatus', NEWS, 7)).toEqual({ gated: false, endsAt: NOON + 5 * MIN });

    // The window ends: the unused 2 minutes are charged, and the site needs Open again.
    await step(2000);
    expect(f.server.siteUsage['news.example.com']).toBe(180);
    expect(f.server.siteUsage['unused:news.example.com']).toBe(120);
    expect(f.server.usage).toBe(300);
    expect(before - (await left())).toBeCloseTo(300, 0);
    expect(await gate('gateStatus', NEWS, 7)).toMatchObject({ gated: true });
    expect(c.chrome.storage.local.data.windows).toEqual({});
  });

  it('keeps every tab of the site open and counting while its window runs', async () => {
    await boot();
    await open(NEWS, 7);
    show(NEWS, 9);
    c.activated.forEach((fn) => fn());
    await send({ type: 'getTimeLeft' });
    expect(await gate('gateStatus', NEWS, 9)).toEqual({ gated: false, endsAt: NOON + 5 * MIN });
    await step(MIN);
    expect(f.server.siteUsage['news.example.com']).toBe(60);
  });

  it('charges each site its own window, even when they overlap', async () => {
    await boot();
    const before = await left();
    await open(NEWS, 7);
    await open(CHAT, 8);
    expect(before - (await left())).toBeCloseTo(600, 0);
  });

  it('charges nothing when the wait is cancelled', async () => {
    await boot({ open_delay_seconds: 30 });
    show(NEWS, 7);
    const before = await left();
    await gate('gateStart', NEWS, 7);
    vi.setSystemTime(NOON + 10_000);
    expect(await gate('gateReset', NEWS, 7)).toMatchObject({ gated: true });
    vi.setSystemTime(NOON + 40_000);
    expect(await gate('gatePass', NEWS, 7)).toMatchObject({ gated: true });
    expect(await left()).toBeCloseTo(before, 0);
    expect(c.chrome.storage.local.data.windows ?? {}).toEqual({});
  });

  it('keeps a window that uses up the last of the limit open and counted until it ends', async () => {
    // 23 minutes, less the 20 held back for the phone apps, leaves 3.
    await boot({ daily_limit_minutes: 23 });
    expect(await open(NEWS, 7)).toEqual({ gated: false, endsAt: NOON + 3 * MIN });
    expect(await left()).toBe(0);

    await step(MIN);
    expect(f.server.siteUsage['news.example.com']).toBe(60);
    expect(redirected.filter((r) => r.id === 7)).toEqual([]);
    const budget = rules.find((r) => r.condition.requestDomains?.includes('chat.example.com'));
    expect(budget?.condition.requestDomains).not.toContain('news.example.com');

    await step(MIN);
    await step(MIN);
    expect(f.server.siteUsage['news.example.com']).toBe(180);
    expect(f.server.siteUsage['unused:news.example.com']).toBeUndefined(); // used to the end
    expect(redirected.some((r) => r.id === 7 && r.url.includes('budget=1'))).toBe(true);
    const after = rules.find((r) => r.condition.requestDomains?.includes('chat.example.com'));
    expect(after?.condition.requestDomains).toContain('news.example.com');
  });

  it('charges an ended window that was not yet charged before opening the site again', async () => {
    await boot();
    await open(NEWS, 7);
    vi.setSystemTime(NOON + 6 * MIN); // the window ended and no tick or alarm has run since
    expect(await open(NEWS, 7)).toEqual({ gated: false, endsAt: NOON + 11 * MIN });
    await send({ type: 'sync' });
    expect(f.server.siteUsage['unused:news.example.com']).toBe(300);
  });

  it('uses the length from Settings for new windows only', async () => {
    await boot({ access_window_minutes: 10 });
    expect(await open(NEWS, 7)).toEqual({ gated: false, endsAt: NOON + 10 * MIN });
    f.server.settings[0].access_window_minutes = 2;
    await send({ type: 'sync' });
    expect(await gate('gateStatus', NEWS, 7)).toEqual({ gated: false, endsAt: NOON + 10 * MIN });
    expect(await open(CHAT, 8)).toEqual({ gated: false, endsAt: NOON + 2 * MIN });
  });

  it('charges a window that ended while Chrome was closed when Chrome starts', async () => {
    f.server.seed();
    Object.assign(f.server.settings[0], { budget_sites: ['news.example.com'] });
    c.chrome.storage.local.data.windows = {
      'news.example.com': {
        day: '2026-12-02',
        start: NOON - 10 * MIN,
        end: NOON - 5 * MIN,
        secs: 300,
        used: 100
      }
    };
    await startBrowser(c);
    expect(f.server.siteUsage['unused:news.example.com']).toBe(200);
    expect(c.chrome.storage.local.data.windows).toEqual({});
  });

  it('sets an alarm for the next window to end, and moves it on when that one ends', async () => {
    await boot();
    await open(NEWS, 7);
    vi.setSystemTime(NOON + 2 * MIN);
    await open(CHAT, 8);
    const ends = () => alarms.filter((a) => a.name === 'window').map((a) => a.when);
    expect(ends().at(-1)).toBe(NOON + 5 * MIN);

    vi.setSystemTime(NOON + 5 * MIN);
    c.alarmFns.forEach((fn) => fn({ name: 'window' }));
    await send({ type: 'getTimeLeft' });
    expect(ends().at(-1)).toBe(NOON + 7 * MIN);
    expect(f.server.siteUsage['unused:news.example.com'] ?? 0).toBe(0); // still pending
    expect(
      (c.chrome.storage.local.data.windows as Record<string, unknown>)['news.example.com']
    ).toBeUndefined();
  });

  it('sends no old tracked-only time to the server, only the sites that are still tracked', async () => {
    f.server.seed();
    Object.assign(f.server.settings[0], { budget_sites: ['news.example.com'] });
    c.chrome.storage.local.data.pendingSiteUsage = {
      '2026-12-02': { 'extra:a.example': 300, 'news.example.com': 60 }
    };
    await reloadExtension(c);
    expect(f.server.siteUsage['news.example.com']).toBe(60);
    expect(Object.keys(f.server.siteUsage).filter((k) => k.startsWith('extra:'))).toEqual([]);
    expect(JSON.stringify(c.chrome.storage.local.data.pendingSiteUsage ?? {})).not.toContain(
      'extra:'
    );
  });

  it('drops a stored session record of old tracked-only time without counting it', async () => {
    f.server.seed();
    Object.assign(f.server.settings[0], { budget_sites: ['news.example.com'] });
    c.chrome.storage.session.data.tracking = {
      since: NOON - 2 * MIN,
      site: 'a.example',
      extra: true
    };
    await reloadExtension(c);
    const pending = (c.chrome.storage.local.data.pendingUsage ?? {}) as Record<string, number>;
    expect(Object.values(pending).reduce((a, b) => a + b, 0)).toBe(0);
    expect(f.server.siteUsage).toEqual({});
    expect(f.server.usage).toBe(0);
    expect(c.chrome.storage.session.data.tracking).not.toMatchObject({ extra: true });
  });

  it('records nothing for an idle tab, even an open limit site playing sound', async () => {
    await boot();
    await open(NEWS, 7); // a window is running, so the site would count if it were in front
    const ch = c.chrome as unknown as Record<string, Record<string, unknown>>;
    ch.idle.queryState = async () => 'idle';
    active = { id: 7, url: NEWS, audible: true } as never;
    c.activated.forEach((fn) => fn());
    await send({ type: 'getTimeLeft' }); // the switch is handled before the clock moves on
    await step(MIN);
    await step(MIN);
    expect(f.server.siteUsage['news.example.com'] ?? 0).toBe(0);
  });
});

describe('the queue and the time zone during a sync', () => {
  let c: ReturnType<typeof fakeChrome>;
  let f: ReturnType<typeof fakeServer>;

  beforeEach(() => {
    c = fakeChrome();
    f = fakeServer();
    vi.stubGlobal('chrome', c.chrome);
    vi.stubGlobal('fetch', vi.fn(f.handler));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('applies due changes before it reads blocks and settings', async () => {
    f.server.seed();
    await reloadExtension(c);
    const first = f.server.log.indexOf('apply_pending');
    expect(first).toBeGreaterThanOrEqual(0);
    expect(f.server.log.indexOf('read blocks')).toBeGreaterThan(first);
    expect(f.server.log.indexOf('read settings')).toBeGreaterThan(first);
  });

  it('sets an empty time zone once, across two syncs', async () => {
    f.server.seed();
    await reloadExtension(c);
    await reloadExtension(c);
    expect(f.server.tzPatches).toHaveLength(1);
    expect(f.server.tzPatches[0]).toMatchObject({
      time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone
    });
    const cache = c.chrome.storage.local.data.cache as { settings: { time_zone?: string } };
    expect(cache.settings.time_zone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  it('queues the time zone once when the database says it must wait', async () => {
    f.server.seed();
    f.server.tzLocked = true;
    await reloadExtension(c);
    await reloadExtension(c);
    expect(f.server.queued).toHaveLength(1);
    expect(f.server.queued[0]).toMatchObject({
      change: { op: 'time_zone', tz: Intl.DateTimeFormat().resolvedOptions().timeZone }
    });
    expect(c.chrome.storage.local.data.lastError).toBeNull();
  });

  it('carries on when apply_pending is missing', async () => {
    f.server.seed();
    f.server.applyStatus = 404;
    await reloadExtension(c);
    expect(c.chrome.storage.local.data.lastError).toBeNull();
    const cache = c.chrome.storage.local.data.cache as { blocks: unknown[] };
    expect(cache.blocks).toHaveLength(DEFAULT_BLOCKS.length);
  });
});
