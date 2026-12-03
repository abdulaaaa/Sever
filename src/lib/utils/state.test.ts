import { describe, expect, it, vi } from 'vitest';
import { SUPABASE_URL, SUPABASE_KEY } from './config';
import {
  limitUsage,
  addOpenPhone,
  budgetSiteFor,
  isBudgetSite,
  extraSiteFor,
  trackingFor,
  creditUsage,
  countsWhileIdle,
  decide,
  isAllowed
} from './state';
import { isSiteTarget } from './match';
import { DEFAULT_BLOCKS, DEFAULT_SETTINGS, DEFAULT_FOCUS_CONFIG } from './defaults';
import type {
  Block,
  ExtensionState,
  FocusState,
  PendingSiteUsage,
  PendingUsage,
  Settings
} from '../types';

const at = (day: number, h = 0, m = 0): Date => new Date(2026, 0, day, h, m);

describe('test environment', () => {
  it('uses stub configuration, not the real .env', () => {
    expect(SUPABASE_URL).toBe('http://localhost:54321');
    expect(SUPABASE_KEY).toBe('test-key');
  });

  it('loads state.ts without a configuration error', async () => {
    const error = vi.spyOn(console, 'error');
    vi.resetModules();
    await import('./state');
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

const state = (over: Partial<ExtensionState> = {}): ExtensionState => ({
  blocks: DEFAULT_BLOCKS,
  settings: DEFAULT_SETTINGS,
  used: 0,
  limit: 3600,
  out: false,
  web: 0,
  phone: 0,
  held: 0,
  reserved: 0,
  session: null,
  lastError: null,
  syncedAt: null,
  usingDefaults: true,
  focus: null,
  focusConfig: DEFAULT_FOCUS_CONFIG,
  ...over
});

const block = (over: Partial<Block> & Pick<Block, 'id' | 'target'>): Block => ({
  kind: isSiteTarget(over.target) ? 'site' : 'page',
  person: null,
  schedule: null,
  ...over
});

const JANE = block({ id: 'jane', target: 'instagram.com/jane.doe', person: 'Jane Doe' });

// The default night schedule runs from 9 pm to noon.
const AFTERNOON = at(5, 13);
const NIGHT = at(5, 22);

describe('addOpenPhone', () => {
  const day = '2026-11-08';

  it("adds a limited app's open time to the phone figure and the server total", () => {
    const r = addOpenPhone(day, 900, { 'instagram.com': 600 }, [
      { day, site: 'phone:instagram.com', seconds: 120 },
      { day, site: 'phone:linkedin.com', seconds: 60 }
    ]);
    expect(r).toEqual({ server: 1080, phone: { 'instagram.com': 720, 'linkedin.com': 60 } });
  });

  it('ignores tracked-only apps and sessions started on another day', () => {
    const phone = { 'instagram.com': 600 };
    const r = addOpenPhone(day, 900, phone, [
      { day, site: 'extra:phone:youtube.com', seconds: 300 },
      { day: '2026-11-07', site: 'phone:instagram.com', seconds: 300 }
    ]);
    expect(r).toEqual({ server: 900, phone: { 'instagram.com': 600 } });
    expect(phone).toEqual({ 'instagram.com': 600 });
  });
});

describe('limitUsage', () => {
  it('holds 20 minutes when nothing is used on the phone', () => {
    expect(limitUsage(0, 0, {})).toEqual({ web: 0, phone: 0, held: 1200, used: 1200 });
  });

  it('keeps the hold at 20 minutes while phone time is within the allowances', () => {
    const r = limitUsage(1500, 0, { 'instagram.com': 600, 'linkedin.com': 300 });
    expect(r).toEqual({ web: 600, phone: 900, held: 1200, used: 1800 });
  });

  it("holds an app's real time when it goes over, plus the other app's allowance", () => {
    const r = limitUsage(1080, 0, { 'instagram.com': 1080 });
    expect(r.held).toBe(1080 + 300);
    expect(r.web).toBe(0);
  });

  it('takes phone time off the total and never goes below zero', () => {
    expect(limitUsage(2000, 0, { 'linkedin.com': 500 }).web).toBe(1500);
    expect(limitUsage(100, 0, { 'instagram.com': 500 }).web).toBe(0);
  });

  it('adds pending website seconds', () => {
    expect(limitUsage(600, 120, {}).web).toBe(720);
  });

  it('runs websites out at 60 minutes with a limit of 80', () => {
    const limit = 80 * 60;
    expect(limitUsage(3599, 0, {}).used).toBeLessThan(limit);
    expect(limitUsage(3600, 0, {}).used).toBeGreaterThanOrEqual(limit);
  });
});

describe('budgetSiteFor and isBudgetSite', () => {
  it('finds the budget site an address belongs to', () => {
    expect(budgetSiteFor('https://old.reddit.com/r/all', DEFAULT_SETTINGS)).toBe('reddit.com');
    expect(budgetSiteFor('https://twitter.com/home', DEFAULT_SETTINGS)).toBe('x.com');
    expect(isBudgetSite('https://www.tiktok.com/', DEFAULT_SETTINGS)).toBe(true);
  });

  it('returns null for other sites', () => {
    expect(budgetSiteFor('https://example.com/', DEFAULT_SETTINGS)).toBeNull();
    expect(isBudgetSite('https://example.com/', DEFAULT_SETTINGS)).toBe(false);
  });

  it('normalises the configured sites', () => {
    const settings: Settings = { ...DEFAULT_SETTINGS, budget_sites: ['www.Twitter.com'] };
    expect(budgetSiteFor('https://x.com/home', settings)).toBe('x.com');
  });
});

describe('extraSiteFor', () => {
  it('finds YouTube and WhatsApp, including their subdomains', () => {
    expect(extraSiteFor('https://www.youtube.com/watch?v=abc')).toBe('youtube.com');
    expect(extraSiteFor('https://music.youtube.com/')).toBe('youtube.com');
    expect(extraSiteFor('https://web.whatsapp.com/')).toBe('whatsapp.com');
  });

  it('returns null for other sites and invalid addresses', () => {
    expect(extraSiteFor('https://example.com/youtube.com')).toBeNull();
    expect(extraSiteFor('https://notyoutube.com/')).toBeNull();
    expect(extraSiteFor('not a url')).toBeNull();
  });
});

describe('trackingFor', () => {
  const focus: FocusState = { task: 'write', totalMs: 3_600_000, phase: 'focus', endsAt: 10_000 };
  const YT = 'https://www.youtube.com/watch?v=abc';

  it('tracks nothing without an address or on an unrelated site', () => {
    expect(trackingFor(null, state(), 5)).toBeNull();
    expect(trackingFor('https://example.com/', state(), 5)).toBeNull();
  });

  it('counts a budget site against the limit until the limit is used up', () => {
    expect(trackingFor('https://old.reddit.com/r/all', state(), 5)).toEqual({
      since: 5,
      site: 'reddit.com'
    });
    expect(trackingFor('https://old.reddit.com/r/all', state({ out: true }), 5)).toBeNull();
  });

  it('counts nothing on a budget site until its open gate has been passed', () => {
    expect(trackingFor('https://x.com/home', state(), 5, true)).toBeNull();
    expect(trackingFor('https://x.com/home', state(), 5, false)).toEqual({
      since: 5,
      site: 'x.com'
    });
    // The gate is only for budget sites
    expect(trackingFor('https://web.whatsapp.com/', state(), 5, true)).toEqual({
      since: 5,
      site: 'whatsapp.com',
      extra: true
    });
  });

  it('records YouTube and WhatsApp apart from the limit, even when it is used up', () => {
    expect(trackingFor(YT, state(), 5)).toEqual({ since: 5, site: 'youtube.com', extra: true });
    expect(trackingFor('https://web.whatsapp.com/', state({ out: true }), 5)).toEqual({
      since: 5,
      site: 'whatsapp.com',
      extra: true
    });
  });

  it('logs YouTube with the session while the lock-in timer runs', () => {
    expect(trackingFor(YT, state({ focus }), 5)).toEqual({ since: 5, focusVideo: true });
    expect(trackingFor(YT, state({ focus: { ...focus, phase: 'paused' } }), 5)).toEqual({
      since: 5,
      site: 'youtube.com',
      extra: true
    });
    expect(trackingFor('https://web.whatsapp.com/', state({ focus }), 5)).toEqual({
      since: 5,
      site: 'whatsapp.com',
      extra: true
    });
  });

  it('treats a site in both lists as a budget site', () => {
    const settings: Settings = { ...DEFAULT_SETTINGS, budget_sites: ['youtube.com'] };
    expect(trackingFor(YT, state({ settings }), 5)).toEqual({ since: 5, site: 'youtube.com' });
    expect(trackingFor(YT, state({ settings, out: true }), 5)).toBeNull();
  });
});

describe('creditUsage', () => {
  const DAY = '2026-10-07';

  it('adds budget-site time to the daily total and to the site', () => {
    const usage: PendingUsage = { [DAY]: 10 };
    const sites: PendingSiteUsage = { [DAY]: { 'reddit.com': 4 } };
    creditUsage({ since: 0, site: 'reddit.com' }, 30, DAY, usage, sites);
    expect(usage).toEqual({ [DAY]: 40 });
    expect(sites).toEqual({ [DAY]: { 'reddit.com': 34 } });
  });

  it('keeps tracked-only time out of the daily total, under its own key', () => {
    const usage: PendingUsage = { [DAY]: 10 };
    const sites: PendingSiteUsage = {};
    creditUsage({ since: 0, site: 'youtube.com', extra: true }, 30, DAY, usage, sites);
    creditUsage({ since: 0, site: 'whatsapp.com', extra: true }, 5, DAY, usage, sites);
    expect(usage).toEqual({ [DAY]: 10 });
    expect(sites).toEqual({ [DAY]: { 'extra:youtube.com': 30, 'extra:whatsapp.com': 5 } });
  });

  it('records nothing for lock-in YouTube or for no time', () => {
    const usage: PendingUsage = {};
    const sites: PendingSiteUsage = {};
    creditUsage({ since: 0, focusVideo: true }, 30, DAY, usage, sites);
    creditUsage({ since: 0, site: 'reddit.com' }, 0, DAY, usage, sites);
    expect(usage).toEqual({});
    expect(sites).toEqual({});
  });
});

describe('countsWhileIdle', () => {
  const focus: FocusState = { task: 'write', totalMs: 3_600_000, phase: 'focus', endsAt: 10_000 };
  const YT = 'https://www.youtube.com/watch?v=abc';

  it('keeps counting a YouTube video that is playing', () => {
    expect(countsWhileIdle(YT, true, state())).toBe(true);
  });

  it('stops for a silent video and for other sites', () => {
    expect(countsWhileIdle(YT, false, state())).toBe(false);
    expect(countsWhileIdle('https://web.whatsapp.com/', true, state())).toBe(false);
    expect(countsWhileIdle('https://www.reddit.com/', true, state())).toBe(false);
  });

  it('stops during a lock-in session and when YouTube is a budget site', () => {
    expect(countsWhileIdle(YT, true, state({ focus }))).toBe(false);
    const settings: Settings = { ...DEFAULT_SETTINGS, budget_sites: ['youtube.com'] };
    expect(countsWhileIdle(YT, true, state({ settings }))).toBe(false);
  });
});

describe('decide', () => {
  it('allows invalid, internal and unrelated addresses', () => {
    expect(decide('not a url', state(), NIGHT)).toBeNull();
    expect(decide('chrome://extensions', state(), NIGHT)).toBeNull();
    expect(decide('https://example.com/', state({ out: true }), NIGHT)).toBeNull();
  });

  it('blocks an always-on page at any time', () => {
    expect(decide('https://x.com/settings/content_you_see', state(), AFTERNOON)).toEqual({
      id: 'default-1'
    });
  });

  it('blocks a scheduled site only inside its window', () => {
    expect(decide('https://www.instagram.com/', state(), NIGHT)).toEqual({ id: 'default-5' });
    expect(decide('https://www.instagram.com/', state(), AFTERNOON)).toBeNull();
  });

  it('lets an allow rule win over a block', () => {
    expect(decide('https://www.linkedin.com/jobs/view/1', state(), NIGHT)).toBeNull();
    expect(decide('https://www.linkedin.com/feed', state(), NIGHT)).toEqual({ id: 'default-4' });
  });

  it("always lets LinkedIn's outbound link pages through, so Apply reaches the company site", () => {
    const apply =
      'https://www.linkedin.com/safety/go/?url=https%3A%2F%2Fjobs.example.com%2F1&urlhash=x';
    expect(decide(apply, state(), NIGHT)).toBeNull();
    expect(
      decide('https://www.linkedin.com/redir/redirect?url=https%3A%2F%2Fa.com', state(), NIGHT)
    ).toBeNull();
    expect(isAllowed(apply, [])).toBe(true);
    expect(isAllowed('https://www.linkedin.com/safety', [])).toBe(false);
  });

  it('prefers a person block over a plain block on the same address', () => {
    const blocks = [block({ id: 'site', target: 'instagram.com' }), JANE];
    expect(decide('https://www.instagram.com/jane.doe', state({ blocks }), AFTERNOON)).toEqual({
      id: 'jane'
    });
  });

  it('blocks a search or lookalike profile for a blocked person', () => {
    const st = state({ blocks: [JANE] });
    expect(decide('https://www.google.com/search?q=jane+doe', st, AFTERNOON)).toEqual({
      id: 'jane',
      watch: true
    });
    expect(decide('https://www.instagram.com/jane_doe2/', st, AFTERNOON)).toEqual({
      id: 'jane',
      watch: true
    });
  });

  it('blocks budget sites only once the daily limit is used up', () => {
    expect(decide('https://www.tiktok.com/', state({ out: true }), AFTERNOON)).toEqual({
      budget: true
    });
    expect(decide('https://www.tiktok.com/', state(), AFTERNOON)).toBeNull();
  });

  describe('while YouTube is minimized', () => {
    const settings: Settings = {
      ...DEFAULT_SETTINGS,
      yt_minimize_schedule: { start: '21:00', end: '12:00', days: [0, 1, 2, 3, 4, 5, 6] }
    };

    it('closes feeds and Shorts at night but leaves watching and search open', () => {
      const st = state({ settings });
      expect(decide('https://www.youtube.com/feed/subscriptions', st, NIGHT)).toEqual({ yt: true });
      expect(decide('https://www.youtube.com/shorts/abc', st, NIGHT)).toEqual({ yt: true });
      expect(decide('https://m.youtube.com/@name/shorts', st, NIGHT)).toEqual({ yt: true });
      expect(decide('https://www.youtube.com/watch?v=abc', st, NIGHT)).toBeNull();
      expect(decide('https://www.youtube.com/results?search_query=lofi', st, NIGHT)).toBeNull();
    });

    it('leaves YouTube alone in the afternoon or with no schedule', () => {
      expect(
        decide('https://www.youtube.com/shorts/abc', state({ settings }), AFTERNOON)
      ).toBeNull();
      const off = state({ settings: { ...settings, yt_minimize_schedule: null } });
      expect(decide('https://www.youtube.com/shorts/abc', off, NIGHT)).toBeNull();
    });

    it('still reports a lock-in session as the reason when one is running', () => {
      const focus: FocusState = { task: 'w', totalMs: 1, phase: 'focus', endsAt: 1 };
      expect(
        decide('https://www.youtube.com/shorts/abc', state({ settings, focus }), NIGHT)
      ).toEqual({ focus: true });
    });
  });

  describe('during a lock-in session', () => {
    const focus: FocusState = { task: 'write', totalMs: 3_600_000, phase: 'focus', endsAt: 10_000 };
    const settings: Settings = {
      ...DEFAULT_SETTINGS,
      budget_sites: [...DEFAULT_SETTINGS.budget_sites, 'youtube.com']
    };

    it('blocks the session sites even with time left', () => {
      expect(decide('https://www.tiktok.com/', state({ focus }), AFTERNOON)).toEqual({
        focus: true
      });
    });

    it('still honours an allow rule', () => {
      expect(decide('https://www.linkedin.com/jobs', state({ focus }), AFTERNOON)).toBeNull();
    });

    it('closes YouTube feeds and Shorts but not watching or search', () => {
      const st = state({ focus });
      expect(decide('https://www.youtube.com/feed/subscriptions', st, AFTERNOON)).toEqual({
        focus: true
      });
      expect(decide('https://www.youtube.com/shorts/abc', st, AFTERNOON)).toEqual({ focus: true });
      expect(decide('https://www.youtube.com/@name/shorts', st, AFTERNOON)).toEqual({
        focus: true
      });
      expect(decide('https://www.youtube.com/watch?v=abc', st, AFTERNOON)).toBeNull();
      expect(decide('https://www.youtube.com/results?search_query=lofi', st, AFTERNOON)).toBeNull();
    });

    it('lets YouTube ignore the daily limit while the timer runs, but not on a break', () => {
      const url = 'https://www.youtube.com/watch?v=abc';
      expect(decide(url, state({ focus, settings, out: true }), AFTERNOON)).toBeNull();
      expect(
        decide(url, state({ focus: { ...focus, phase: 'break' }, settings, out: true }), AFTERNOON)
      ).toEqual({
        budget: true
      });
    });
  });
});

describe('access windows', () => {
  const NOW = new Date(2026, 0, 5, 12, 0);
  const win = (end: number, secs = 300, used = 0) => ({
    'x.com': { day: '2026-01-05', start: end - secs * 1000, end, secs, used }
  });

  it('lets a site with an active window through when out, and blocks it after', () => {
    const live = state({ out: true, windows: win(NOW.getTime() + 60_000) });
    expect(decide('https://x.com/home', live, NOW)).toBeNull();
    const over = state({ out: true, windows: win(NOW.getTime() - 1) });
    expect(decide('https://x.com/home', over, NOW)).toEqual({ budget: true });
  });

  it('a scheduled block still wins over the window', () => {
    const block: Block = {
      id: 'b1',
      kind: 'site',
      target: 'x.com',
      schedule: { days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '23:59' }
    } as unknown as Block;
    const st = state({ out: true, blocks: [block], windows: win(NOW.getTime() + 60_000) });
    expect(decide('https://x.com/home', st, NOW)).toEqual({ id: 'b1' });
  });

  it('trackingFor marks a site with an active window and tracks it even when out', () => {
    const now = NOW.getTime();
    const st = state({ out: true, windows: win(now + 60_000) });
    expect(trackingFor('https://x.com/home', st, now)).toEqual({
      since: now,
      site: 'x.com',
      window: true
    });
    expect(trackingFor('https://x.com/home', state({ out: true }), now)).toBeNull();
  });

  describe('loadState', () => {
    it('adds the window hold to used and flips out past the limit', async () => {
      const now = Date.now();
      const day = (await import('./schedule')).dayKey();
      const store: Record<string, unknown> = {
        cache: {
          blocks: [],
          settings: { ...DEFAULT_SETTINGS, daily_limit_minutes: 10 },
          usage: { day, seconds: 400, phone: {} }
        },
        windows: { 'x.com': { day, start: now, end: now + 300_000, secs: 300, used: 0 } }
      };
      vi.stubGlobal('chrome', { storage: { local: { get: async () => store } } });
      const { loadState } = await import('./state');
      const s = await loadState();
      vi.unstubAllGlobals();
      expect(s.reserved).toBe(300);
      expect(s.web).toBe(400);
      expect(s.used).toBeGreaterThanOrEqual(700);
      expect(s.out).toBe(true);
      expect(Object.keys(s.windows ?? {})).toEqual(['x.com']);
    });
  });
});
