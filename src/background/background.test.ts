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
    usage: 0, // today's seconds in the usage table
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
    if (table === 'rpc/phone_open_seconds') return reply(200, []);
    if (table === 'usage' && req.method === 'GET') {
      return reply(200, asUser && server.usage ? [{ seconds: server.usage }] : []);
    }
    const rows = table === 'blocks' ? server.blocks : table === 'settings' ? server.settings : [];

    if (req.method === 'GET') {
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
      onAlarm: noopEvent
    },
    idle: {
      setDetectionInterval: () => {},
      queryState: async () => 'active',
      onStateChanged: noopEvent
    },
    tabs: {
      query: async () => [],
      update: async () => {},
      onActivated: noopEvent,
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

  return { chrome, installed, startup, messages };
}

// A new service worker: everything held in memory is gone, chrome.storage and the database stay.
async function bootWorker(c: ReturnType<typeof fakeChrome>): Promise<void> {
  c.installed.length = 0;
  c.startup.length = 0;
  c.messages.length = 0;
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

  it('shows the countdown only on an open budget site', async () => {
    await boot();
    const show = async (url: string) =>
      ((await send({ type: 'shouldShowCountdown' }, script(url))) as { show: boolean }).show;

    expect(await show(BUDGET)).toBe(true);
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

  it('leaves YouTube alone outside it', async () => {
    expect(ytRule(await rulesAt(15))).toBeUndefined();
    expect(c.chrome.storage.local.data.ytMinimize).toBe(false);
  });
});
