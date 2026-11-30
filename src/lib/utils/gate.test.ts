import { describe, it, expect } from 'vitest';
import { openDelay, gateOpen, gateStart, gatePass, gateReset, type Gates } from './gate';
import { DEFAULT_SETTINGS } from './defaults';

describe('openDelay', () => {
  it('is 30 seconds when the setting has never been saved', () => {
    expect(openDelay(DEFAULT_SETTINGS)).toBe(30);
    expect(openDelay({ ...DEFAULT_SETTINGS, open_delay_seconds: undefined })).toBe(30);
  });

  it('uses the saved value, kept between 0 and 300 whole seconds', () => {
    expect(openDelay({ ...DEFAULT_SETTINGS, open_delay_seconds: 0 })).toBe(0);
    expect(openDelay({ ...DEFAULT_SETTINGS, open_delay_seconds: 45.6 })).toBe(46);
    expect(openDelay({ ...DEFAULT_SETTINGS, open_delay_seconds: 9999 })).toBe(300);
    expect(openDelay({ ...DEFAULT_SETTINGS, open_delay_seconds: -5 })).toBe(0);
    expect(openDelay({ ...DEFAULT_SETTINGS, open_delay_seconds: NaN })).toBe(30);
  });
});

describe('the open gate', () => {
  const X = 'x.com';

  it('starts closed', () => {
    expect(gateOpen({}, 1, X)).toBe(false);
  });

  it('opens once the full wait has passed', () => {
    const g = gateStart({}, 1, X, 1000);
    expect(gateOpen(g, 1, X)).toBe(false);
    const open = gatePass(g, 1, X, 31_000, 30);
    expect(open && gateOpen(open, 1, X)).toBe(true);
  });

  it('refuses to open early, or without a wait being started', () => {
    const g = gateStart({}, 1, X, 1000);
    expect(gatePass(g, 1, X, 20_000, 30)).toBeNull();
    expect(gatePass({}, 1, X, 99_000, 30)).toBeNull();
  });

  it('is kept per tab and per site', () => {
    const open = gatePass(gateStart({}, 1, X, 0), 1, X, 30_000, 30)!;
    expect(gateOpen(open, 2, X)).toBe(false);
    expect(gateOpen(open, 1, 'reddit.com')).toBe(false);
    // A wait started for one site doesn't open another
    expect(gatePass(gateStart({}, 1, X, 0), 1, 'reddit.com', 30_000, 30)).toBeNull();
  });

  it('closes again on reset, and the wait starts over', () => {
    const open: Gates = gatePass(gateStart({}, 1, X, 0), 1, X, 30_000, 30)!;
    const reset = gateReset(open, 1);
    expect(gateOpen(reset, 1, X)).toBe(false);
    expect(gatePass(reset, 1, X, 60_000, 30)).toBeNull();
  });

  it('does not change the gates it was given', () => {
    const g: Gates = {};
    gateStart(g, 1, X, 0);
    expect(g).toEqual({});
  });
});
