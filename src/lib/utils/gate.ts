// The wait before a daily-limit site opens. Each tab has its own gate: you click Open, wait
// out the delay, and only then is the page shown and its time counted. Switching tabs closes it.
import type { Settings } from '../types';

export const DEFAULT_OPEN_DELAY = 30; // seconds
export const MAX_OPEN_DELAY = 300;
const SLACK_MS = 250; // timers in the page can fire a little before the worker's clock agrees

// The wait in whole seconds; 0 means no wait.
export function openDelay(settings: Settings): number {
  const v = settings.open_delay_seconds;
  if (typeof v !== 'number' || !Number.isFinite(v)) return DEFAULT_OPEN_DELAY;
  return Math.min(MAX_OPEN_DELAY, Math.max(0, Math.round(v)));
}

export interface Gate {
  site: string;
  startedAt: number; // when Open was clicked (ms)
  open: boolean;
}

// Keyed by tab id. Kept in chrome.storage.session, so it's gone when Chrome closes.
export type Gates = Record<string, Gate>;

export const gateOpen = (gates: Gates, tab: number, site: string): boolean =>
  !!gates[tab]?.open && gates[tab].site === site;

export const gateStart = (gates: Gates, tab: number, site: string, now: number): Gates => ({
  ...gates,
  [tab]: { site, startedAt: now, open: false }
});

// The gates with this tab's open, or null if its wait wasn't started or isn't over.
export function gatePass(
  gates: Gates,
  tab: number,
  site: string,
  now: number,
  delay: number
): Gates | null {
  const g = gates[tab];
  if (!g || g.site !== site || now - g.startedAt < delay * 1000 - SLACK_MS) return null;
  return { ...gates, [tab]: { ...g, open: true } };
}

export function gateReset(gates: Gates, tab: number): Gates {
  const rest = { ...gates };
  delete rest[tab];
  return rest;
}
