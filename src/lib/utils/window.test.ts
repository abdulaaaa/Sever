import { describe, it, expect } from 'vitest';
import {
  windowMinutes,
  windowOpen,
  windowActive,
  windowHold,
  windowCredit,
  windowExpire,
  windowNextEnd,
  windowTimers,
  cleanWindows
} from './window';
import { DEFAULT_SETTINGS } from './defaults';
import type { Windows } from '../types';

const S = DEFAULT_SETTINGS;
const NOON = new Date(2026, 11, 2, 12, 0, 0).getTime();
const MIN = 60_000;
const LI = 'linkedin.com';
const IG = 'instagram.com';

describe('windowMinutes', () => {
  it('is 5 when the setting has never been saved', () => {
    expect(windowMinutes(S)).toBe(5);
    expect(windowMinutes({ ...S, access_window_minutes: NaN })).toBe(5);
  });

  it('uses the saved value, kept between 1 and 60 whole minutes', () => {
    expect(windowMinutes({ ...S, access_window_minutes: 10 })).toBe(10);
    expect(windowMinutes({ ...S, access_window_minutes: 2.6 })).toBe(3);
    expect(windowMinutes({ ...S, access_window_minutes: 0 })).toBe(1);
    expect(windowMinutes({ ...S, access_window_minutes: 999 })).toBe(60);
  });
});

describe('opening a window', () => {
  it('runs for the set length from now, on today', () => {
    const w = windowOpen({}, LI, NOON, 3600, S)[LI];
    expect(w).toEqual({ day: '2026-12-02', start: NOON, end: NOON + 5 * MIN, secs: 300, used: 0 });
  });

  it('is cut to the time left today', () => {
    expect(windowOpen({}, LI, NOON, 120, S)[LI].secs).toBe(120);
  });

  it('is not opened with no time left', () => {
    expect(windowOpen({}, LI, NOON, 0, S)).toEqual({});
  });

  it('ends at midnight at the latest', () => {
    const late = new Date(2026, 11, 2, 23, 58, 0).getTime();
    const w = windowOpen({}, LI, late, 3600, S)[LI];
    expect(w.secs).toBe(120);
    expect(w.end).toBe(new Date(2026, 11, 3, 0, 0, 0).getTime());
    expect(w.day).toBe('2026-12-02');
  });

  it('changes nothing if the site already has a running window', () => {
    const w = windowOpen({}, LI, NOON, 3600, S);
    expect(windowOpen(w, LI, NOON + MIN, 3600, { ...S, access_window_minutes: 20 })).toBe(w);
  });

  it('keeps its end when the setting changes later', () => {
    const w = windowOpen({}, LI, NOON, 3600, S);
    const both = windowOpen(w, IG, NOON + MIN, 3600, { ...S, access_window_minutes: 20 });
    expect(both[LI].end).toBe(NOON + 5 * MIN);
    expect(both[IG].secs).toBe(1200);
  });
});

describe('active windows', () => {
  const w = windowOpen({}, LI, NOON, 3600, S);

  it('is active until its end', () => {
    expect(windowActive(w, LI, NOON + 4 * MIN)).not.toBeNull();
    expect(windowActive(w, LI, NOON + 5 * MIN)).toBeNull();
    expect(windowActive(w, IG, NOON)).toBeNull();
  });

  it('holds the whole window back, less the time used in it', () => {
    expect(windowHold(w)).toBe(300);
    expect(windowHold(windowCredit(w, LI, 180))).toBe(120);
  });

  it('holds each site separately, even when windows overlap', () => {
    const both = windowOpen(w, IG, NOON + MIN, 3600, S);
    expect(windowHold(both)).toBe(600);
  });

  it('never counts more used time than the window has', () => {
    expect(windowCredit(w, LI, 999)[LI].used).toBe(300);
    expect(windowCredit(w, IG, 60)).toBe(w);
  });

  it('keeps holding an ended window until its unused time is charged', () => {
    expect(windowHold(w)).toBe(300);
    expect(windowHold(windowExpire(w, NOON + 5 * MIN).windows)).toBe(0);
  });
});

describe('ending windows', () => {
  it('hands back the unused time to be charged, and drops the window', () => {
    const w = windowCredit(windowOpen({}, LI, NOON, 3600, S), LI, 180);
    expect(windowExpire(w, NOON + 4 * MIN)).toEqual({ windows: w, unused: [] });
    expect(windowExpire(w, NOON + 5 * MIN)).toEqual({
      windows: {},
      unused: [{ day: '2026-12-02', site: LI, secs: 120 }]
    });
  });

  it('charges nothing for a window that was used to the end', () => {
    const w = windowCredit(windowOpen({}, LI, NOON, 3600, S), LI, 300);
    expect(windowExpire(w, NOON + 5 * MIN).unused).toEqual([]);
  });

  it('gives the earliest end, for the alarm', () => {
    const both = windowOpen(windowOpen({}, LI, NOON, 3600, S), IG, NOON + MIN, 3600, S);
    expect(windowNextEnd(both)).toBe(NOON + 5 * MIN);
    expect(windowNextEnd({})).toBeNull();
  });
});

describe('stored windows', () => {
  it('drops entries that are not well formed, so they are never charged', () => {
    const good = windowOpen({}, LI, NOON, 3600, S);
    const raw = {
      ...good,
      'a.com': { day: '2026-12-02', start: NOON, end: 'soon', secs: 300, used: 0 },
      'b.com': { start: NOON, end: NOON + MIN, secs: 60, used: 0 },
      'c.com': null,
      'd.com': { day: '2026-12-02', start: NOON, end: NOON + MIN, secs: -1, used: 0 },
      'e.com': { day: '2026-12-02', start: NOON, end: NOON + MIN, secs: 60, used: 61 },
      'f.com': { day: '2026-12-02', start: NOON, end: NOON, secs: 60, used: 0 }
    };
    expect(cleanWindows(raw)).toEqual(good);
    expect(cleanWindows(undefined)).toEqual({});
    expect(cleanWindows('x')).toEqual({});
  });

  it('cleans what it is given before expiring', () => {
    const raw = { 'a.com': { day: '2026-12-02', end: NOON } } as unknown as Windows;
    expect(windowExpire(raw, NOON + MIN)).toEqual({ windows: {}, unused: [] });
  });
});

describe('page timers', () => {
  it('warns 30 seconds before the lock', () => {
    expect(windowTimers(NOON + 5 * MIN, NOON)).toEqual({ warnIn: 270_000, lockIn: 300_000 });
  });

  it('gives no warning with under 30 seconds left', () => {
    expect(windowTimers(NOON + 20_000, NOON)).toEqual({ warnIn: null, lockIn: 20_000 });
  });

  it('locks straight away once the end has passed', () => {
    expect(windowTimers(NOON, NOON + 1000)).toEqual({ warnIn: null, lockIn: 0 });
  });
});
