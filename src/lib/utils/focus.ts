// Lock-in mode helpers.
import { normHost, matches } from './match';
import { schedActive } from './schedule';
import type { ExtensionState, FocusDay, FocusState } from '../types';

const YOUTUBE = 'youtube.com';
// The only parts of YouTube closed during a session; search and watching stay open.
// Feed pages, Shorts, and a channel's Shorts tab ("/@name/shorts").
export const FOCUS_YT_BLOCKED = '(feed|shorts|[^?#]*/shorts)';
export const FOCUS_YT_RE = new RegExp(`^([a-z0-9-]+\\.)*youtube\\.com/${FOCUS_YT_BLOCKED}(/|$)`);

export const isYouTube = (url: string): boolean => matches(url, YOUTUBE);
// "https://www.youtube.com/watch?v=abc&t=158s" -> "abc"
export function videoId(link: string): string | null {
  try {
    const u = new URL(link);
    if (normHost(u.hostname) === 'youtu.be') return u.pathname.slice(1) || null;
    if (!isYouTube(link)) return null;
    // "/watch?v=ID", or "/live/ID", "/shorts/ID", "/embed/ID"
    return (
      u.searchParams.get('v') || u.pathname.match(/^\/(live|shorts|embed)\/([\w-]+)/)?.[2] || null
    );
  } catch {
    return null;
  }
}

export const FOCUS_KEYS = [
  'seconds',
  'sessions',
  'video',
  'done',
  'partly',
  'pulled',
  'early'
] as const;

export const emptyFocusDay = (): FocusDay => ({
  seconds: 0,
  sessions: 0,
  video: 0,
  done: 0,
  partly: 0,
  pulled: 0,
  early: 0
});

// Time left in the current phase, in ms.
export function focusLeft(f: FocusState, now: number = Date.now()): number {
  return Math.max(0, f.phase === 'paused' ? f.remainingMs || 0 : f.endsAt - now);
}

// Sites blocked for a whole session: the daily-limit sites, the lock-in list,
// and whatever was on either when the session started. YouTube itself is
// handled on its own.
export function focusSites(
  st: Pick<ExtensionState, 'settings' | 'focusConfig' | 'focus'>
): string[] {
  const all = [...st.settings.budget_sites, ...st.focusConfig.sites, ...(st.focus?.sites || [])];
  return [...new Set(all.map(normHost))].filter((d) => d !== YOUTUBE);
}

// YouTube is cut down to search and watching during a lock-in session, and
// inside the "Minimize YouTube" schedule.
export function ytMinimized(
  st: {
    settings: Pick<ExtensionState['settings'], 'yt_minimize_schedule'>;
    focus?: FocusState | null;
  },
  date: Date = new Date()
): boolean {
  return !!st.focus || schedActive(st.settings.yt_minimize_schedule ?? null, date);
}
