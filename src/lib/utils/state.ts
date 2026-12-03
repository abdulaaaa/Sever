// Current state and the decision about what to do with an address.
import { DEFAULT_BLOCKS, DEFAULT_SETTINGS, DEFAULT_FOCUS_CONFIG } from './defaults';
import {
  EXTRA_SITES,
  EXTRA_PREFIX,
  PHONE_LIMITS,
  PHONE_LIMIT_PREFIX,
  ALWAYS_ALLOWED
} from './config';
import { normHost, normalize, matches } from './match';
import { schedActive, dayKey } from './schedule';
import { watchUrl } from './people';
import { cleanWindows, windowActive, windowHold } from './window';
import { FOCUS_YT_RE, isYouTube, focusSites, ytMinimized } from './focus';
import type {
  Block,
  Settings,
  ExtensionState,
  DecisionResult,
  PendingUsage,
  PendingSiteUsage,
  Session,
  Cache,
  FocusState,
  TrackingState,
  SiteUsageRow
} from '../types';

// ---------- current state ----------
export interface LimitUsage {
  web: number; // website seconds, synced and pending
  phone: number; // phone seconds actually used in the limited apps
  held: number; // phone seconds held back: each app's time or its allowance, whichever is more
  used: number; // web + held, the figure compared with the limit
}

// Adds the time in iPhone apps that are open right now to today's figures. That time only
// reaches the database when the app is closed, so without this it shows up all at once. Only
// the limited apps count, and they go into the server total too, as phone_event does on close.
export function addOpenPhone(
  day: string,
  server: number,
  phone: Record<string, number>,
  open: SiteUsageRow[]
): { server: number; phone: Record<string, number> } {
  const out = { ...phone };
  for (const r of open) {
    if (r.day !== day || !r.site.startsWith(PHONE_LIMIT_PREFIX)) continue;
    const site = r.site.slice(PHONE_LIMIT_PREFIX.length);
    out[site] = (out[site] || 0) + r.seconds;
    server += r.seconds;
  }
  return { server, phone: out };
}

// Splits today's limit time into website and phone time. The server total already includes the
// phone seconds; pending seconds are website time not yet uploaded.
export function limitUsage(
  server: number,
  pending: number,
  phone: Record<string, number>
): LimitUsage {
  let phoneUsed = 0;
  let held = 0;
  for (const [site, minutes] of Object.entries(PHONE_LIMITS)) {
    const s = phone[site] || 0;
    phoneUsed += s;
    held += Math.max(s, minutes * 60);
  }
  const web = Math.max(0, server - phoneUsed) + pending;
  return { web, phone: phoneUsed, held, used: web + held };
}

interface StorageData {
  cache?: Cache;
  pendingUsage?: PendingUsage;
  session?: Session;
  lastError?: string;
  syncedAt?: number;
  focus?: FocusState;
  windows?: unknown;
}

export async function loadState(): Promise<ExtensionState> {
  const s = (await chrome.storage.local.get([
    'cache',
    'pendingUsage',
    'session',
    'lastError',
    'syncedAt',
    'focus',
    'windows'
  ])) as StorageData;

  const blocks = s.cache?.blocks ?? DEFAULT_BLOCKS;
  const settings = s.cache?.settings ?? DEFAULT_SETTINGS;
  const day = dayKey();
  const today = s.cache?.usage?.day === day ? s.cache.usage : null;
  const pending = (s.pendingUsage || {})[day] || 0;
  const usage = limitUsage(today?.seconds || 0, pending, today?.phone || {});
  const { web, phone, held } = usage;
  const windows = cleanWindows(s.windows);
  const reserved = windowHold(windows, Date.now());
  const used = usage.used + reserved;
  const limit = settings.daily_limit_minutes * 60;

  return {
    blocks,
    settings,
    used,
    limit,
    out: used >= limit,
    web,
    phone,
    held,
    reserved,
    windows,
    session: s.session || null,
    lastError: s.lastError || null,
    syncedAt: s.syncedAt || null,
    usingDefaults: !s.cache,
    focus: s.focus || null,
    focusConfig: { ...DEFAULT_FOCUS_CONFIG, ...settings.focus_config }
  };
}

// The budget site this address belongs to, e.g. "instagram.com", or null.
export function budgetSiteFor(url: string, settings: Settings): string | null {
  return settings.budget_sites.map(normHost).find((d) => matches(url, d)) ?? null;
}

export function isBudgetSite(url: string, settings: Settings): boolean {
  return budgetSiteFor(url, settings) !== null;
}

// The tracked-only site this address belongs to, e.g. "youtube.com", or null.
export function extraSiteFor(url: string): string | null {
  return EXTRA_SITES.find((d) => matches(url, d)) ?? null;
}

// Adds counted seconds to the totals that haven't synced yet. A tracked-only site is
// recorded per site under its own key and left out of the day's total, so it can never
// use up the daily limit. Lock-in YouTube is logged with the session, not here.
export function creditUsage(
  tracking: TrackingState,
  secs: number,
  day: string,
  pendingUsage: PendingUsage,
  pendingSiteUsage: PendingSiteUsage
): void {
  if (tracking.focusVideo || secs <= 0) return;
  if (!tracking.extra) pendingUsage[day] = (pendingUsage[day] || 0) + secs;
  if (tracking.site) {
    const key = tracking.extra ? EXTRA_PREFIX + tracking.site : tracking.site;
    const sites = (pendingSiteUsage[day] ||= {});
    sites[key] = (sites[key] || 0) + secs;
  }
}

// A YouTube video that is playing keeps counting with no mouse or keyboard input.
// Not during a lock-in session, and not if YouTube is a budget site.
export function countsWhileIdle(
  url: string,
  audible: boolean,
  st: Pick<ExtensionState, 'settings' | 'focus'>
): boolean {
  return (
    audible && isYouTube(url) && st.focus?.phase !== 'focus' && !isBudgetSite(url, st.settings)
  );
}

// What to count time against while this address is in front, or null for nothing.
export function trackingFor(
  url: string | null,
  st: Pick<ExtensionState, 'settings' | 'out' | 'focus' | 'windows'>,
  now: number,
  gated: boolean = false // a budget site whose open wait hasn't been passed in this tab
): TrackingState | null {
  if (!url) return null;
  // YouTube while the timer runs is logged with the session, not counted against the daily limit.
  if (st.focus?.phase === 'focus' && isYouTube(url)) return { since: now, focusVideo: true };
  const site = budgetSiteFor(url, st.settings);
  if (site) {
    if (gated) return null;
    if (windowActive(st.windows ?? {}, site, now)) return { since: now, site, window: true };
    return st.out ? null : { since: now, site };
  }
  const extra = extraSiteFor(url);
  return extra ? { since: now, site: extra, extra: true } : null;
}

// Is this address on an always-allowed page: one of the user's allow rules or a built-in one?
export function isAllowed(url: string, blocks: Block[]): boolean {
  return (
    ALWAYS_ALLOWED.some((t) => matches(url, t)) ||
    blocks.some((b) => b.kind === 'allow' && matches(url, b.target))
  );
}

// What should happen to this address right now?
// Returns null (allowed), { id } for a block, { focus: true }, { yt: true } or { budget: true }.
export function decide(
  url: string,
  st: ExtensionState,
  date: Date = new Date()
): DecisionResult | null {
  if (!normalize(url)) return null;
  const { blocks, settings, out } = st;
  if (isAllowed(url, blocks)) return null;
  const always = blocks.filter((b) => b.kind !== 'allow' && !b.schedule);
  always.sort((a, b) => (b.person ? 1 : 0) - (a.person ? 1 : 0));
  for (const b of always) if (matches(url, b.target)) return { id: b.id };
  for (const b of blocks) {
    if (b.kind !== 'allow' && b.schedule && schedActive(b.schedule, date) && matches(url, b.target))
      return { id: b.id };
  }
  const hit = watchUrl(url, st);
  if (hit) return { id: hit.id, watch: true };
  if (st.focus) {
    const yt = isYouTube(url);
    if (focusSites(st).some((d) => matches(url, d)) || (yt && FOCUS_YT_RE.test(normalize(url))))
      return { focus: true };
    // While the timer runs, YouTube is for work and ignores the daily limit.
    if (yt && st.focus.phase === 'focus') return null;
  } else if (isYouTube(url) && FOCUS_YT_RE.test(normalize(url)) && ytMinimized(st, date)) {
    return { yt: true };
  }
  if (out) {
    const site = budgetSiteFor(url, settings);
    if (site && !windowActive(st.windows ?? {}, site, date.getTime())) return { budget: true };
  }
  return null;
}
