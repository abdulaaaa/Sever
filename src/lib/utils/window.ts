// Access windows: once its open wait is over, a daily-limit site stays unlocked for a set time.
// The whole window comes off the daily limit as soon as it opens. Time actually spent on the
// site is counted as usual and eats into the window's hold; whatever is left when the window
// ends is charged as unused time. Each site has its own window.
import { dayKey } from './schedule';
import type { AccessWindow, Settings, Windows } from '../types';

const DEFAULT_ACCESS_WINDOW = 5; // minutes
export const MAX_ACCESS_WINDOW = 60;
const WARN_MS = 30_000; // the page warns this long before the site locks again

// The window length in whole minutes, 1 to 60.
export function windowMinutes(settings: Settings): number {
  const v = settings.access_window_minutes;
  if (typeof v !== 'number' || !Number.isFinite(v)) return DEFAULT_ACCESS_WINDOW;
  return Math.min(MAX_ACCESS_WINDOW, Math.max(1, Math.round(v)));
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

// Stored windows with anything malformed dropped, so a bad entry is never charged.
export function cleanWindows(raw: unknown): Windows {
  const out: Windows = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [site, w] of Object.entries(raw as Record<string, Partial<AccessWindow> | null>)) {
    if (!w || typeof w !== 'object' || typeof w.day !== 'string' || !w.day) continue;
    if (!num(w.start) || !num(w.end) || !num(w.secs) || !num(w.used)) continue;
    if (w.secs <= 0 || w.used < 0 || w.used > w.secs || w.end <= w.start) continue;
    out[site] = { day: w.day, start: w.start, end: w.end, secs: w.secs, used: w.used };
  }
  return out;
}

export const windowActive = (windows: Windows, site: string, now: number): AccessWindow | null =>
  windows[site] && now < windows[site].end ? windows[site] : null;

function nextMidnight(now: number): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

// The windows with this site's opened: the set length, cut to the time left today and to
// midnight. Unchanged if the site already has a running window or no time is left.
export function windowOpen(
  windows: Windows,
  site: string,
  now: number,
  remainingSecs: number,
  settings: Settings
): Windows {
  if (windowActive(windows, site, now)) return windows;
  const ms = Math.min(
    windowMinutes(settings) * 60_000,
    Math.floor(remainingSecs) * 1000,
    nextMidnight(now) - now
  );
  if (ms < 1000) return windows;
  const w = { day: dayKey(new Date(now)), start: now, end: now + ms, secs: ms / 1000, used: 0 };
  return { ...windows, [site]: w };
}

// Seconds held back from the daily limit: what is left of every stored window. A window that
// has ended stays held until windowExpire charges its unused time, so nothing is handed back
// in between.
export function windowHold(windows: Windows): number {
  let held = 0;
  for (const w of Object.values(windows)) held += Math.max(0, w.secs - w.used);
  return held;
}

// The windows with seconds spent on the site added to its window, never past its length.
export function windowCredit(windows: Windows, site: string, secs: number): Windows {
  const w = windows[site];
  if (!w || secs <= 0) return windows;
  return { ...windows, [site]: { ...w, used: Math.min(w.secs, w.used + secs) } };
}

export interface Unused {
  day: string;
  site: string;
  secs: number;
}

// Takes out the windows that have ended, with the unused time each one leaves to be charged.
export function windowExpire(
  windows: Windows,
  now: number
): { windows: Windows; unused: Unused[] } {
  const clean = cleanWindows(windows);
  const unused: Unused[] = [];
  let changed = Object.keys(clean).length !== Object.keys(windows).length;
  for (const [site, w] of Object.entries(clean)) {
    if (now < w.end) continue;
    const secs = w.secs - w.used;
    if (secs > 0) unused.push({ day: w.day, site, secs });
    delete clean[site];
    changed = true;
  }
  return { windows: changed ? clean : windows, unused };
}

// When the next window ends, for the worker's alarm.
export function windowNextEnd(windows: Windows): number | null {
  const ends = Object.values(windows).map((w) => w.end);
  return ends.length ? Math.min(...ends) : null;
}

// The page's timers: when to warn that the site is about to lock (null for no warning), and
// when to check again so the cover comes back.
export function windowTimers(
  endsAt: number,
  now: number
): { warnIn: number | null; lockIn: number } {
  const lockIn = Math.max(0, endsAt - now);
  return { warnIn: lockIn >= WARN_MS ? lockIn - WARN_MS : null, lockIn };
}
