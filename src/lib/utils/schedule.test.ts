import { describe, expect, it, vi } from 'vitest';
import {
  schedActive,
  timeLabel,
  daysLabel,
  scheduleLabel,
  isSettingsLocked,
  nextUnlockTime,
  lockClock,
  dayKey
} from './schedule';
import { DEFAULT_SETTINGS } from './defaults';
import type { Schedule, Settings } from '../types';

const at = (day: number, h = 0, m = 0): Date => new Date(2026, 0, day, h, m);

const WEEKDAYS = [1, 2, 3, 4, 5];
const OFFICE: Schedule = { start: '09:00', end: '17:00', days: WEEKDAYS };

describe('schedActive', () => {
  it('is false with no schedule', () => {
    expect(schedActive(null, at(5, 10))).toBe(false);
  });

  it('includes the start minute and excludes the end minute', () => {
    expect(schedActive(OFFICE, at(5, 8, 59))).toBe(false);
    expect(schedActive(OFFICE, at(5, 9, 0))).toBe(true);
    expect(schedActive(OFFICE, at(5, 16, 59))).toBe(true);
    expect(schedActive(OFFICE, at(5, 17, 0))).toBe(false);
  });

  it('respects the days of the week', () => {
    expect(schedActive(OFFICE, at(4, 10))).toBe(false);
    expect(schedActive(OFFICE, at(10, 10))).toBe(false);
  });

  it('carries an overnight window into the next morning', () => {
    const mondayNight: Schedule = { start: '21:00', end: '12:00', days: [1] };
    expect(schedActive(mondayNight, at(5, 21, 30))).toBe(true);
    expect(schedActive(mondayNight, at(6, 8))).toBe(true);
    expect(schedActive(mondayNight, at(6, 12))).toBe(false);
    // Monday morning belongs to Sunday night, and Tuesday night is not scheduled.
    expect(schedActive(mondayNight, at(5, 8))).toBe(false);
    expect(schedActive(mondayNight, at(6, 21, 30))).toBe(false);
  });

  it('treats an empty day list as every day', () => {
    expect(schedActive({ start: '09:00', end: '10:00', days: [] }, at(4, 9, 30))).toBe(true);
  });

  it('treats equal start and end as the whole day', () => {
    const allDay: Schedule = { start: '00:00', end: '00:00', days: [1] };
    expect(schedActive(allDay, at(5, 15))).toBe(true);
    expect(schedActive(allDay, at(6, 15))).toBe(false);
  });
});

describe('timeLabel', () => {
  it('formats 24-hour times as 12-hour labels', () => {
    expect(timeLabel('21:00')).toBe('9 pm');
    expect(timeLabel('21:30')).toBe('9:30 pm');
    expect(timeLabel('09:05')).toBe('9:05 am');
    expect(timeLabel('00:00')).toBe('12 am');
    expect(timeLabel('12:00')).toBe('12 pm');
  });
});

describe('daysLabel', () => {
  it('names the common sets', () => {
    expect(daysLabel(undefined)).toBe('every day');
    expect(daysLabel([])).toBe('every day');
    expect(daysLabel([0, 1, 2, 3, 4, 5, 6])).toBe('every day');
    expect(daysLabel(WEEKDAYS)).toBe('on weekdays');
    expect(daysLabel([6, 0])).toBe('on weekends');
  });

  it('lists other sets from Monday, ignoring duplicates', () => {
    expect(daysLabel([3, 1, 1])).toBe('on Mon, Wed');
    expect(daysLabel([0, 1])).toBe('on Mon, Sun');
  });
});

describe('scheduleLabel', () => {
  it('joins the time and day labels', () => {
    expect(scheduleLabel(OFFICE)).toBe('9 am to 5 pm, on weekdays');
  });
});

describe('isSettingsLocked', () => {
  const settings = (schedule: Schedule | null | undefined): Settings => ({
    ...DEFAULT_SETTINGS,
    settings_unlock_schedule: schedule
  });

  it('is never locked without an unlock schedule', () => {
    expect(isSettingsLocked(settings(null), at(5, 3))).toBe(false);
    expect(isSettingsLocked(settings(undefined), at(5, 3))).toBe(false);
  });

  it('is locked outside the unlock window only', () => {
    expect(isSettingsLocked(settings(OFFICE), at(5, 10))).toBe(false);
    expect(isSettingsLocked(settings(OFFICE), at(5, 18))).toBe(true);
    expect(isSettingsLocked(settings(OFFICE), at(4, 10))).toBe(true);
  });

  it('reads the window in the stored time zone, like the database', () => {
    const office = { ...settings(OFFICE) };
    // 12:00 UTC on Monday 5 Jan 2026 is 21:00 in Tokyo and 07:00 in New York
    const noonUtc = new Date(Date.UTC(2026, 0, 5, 12, 0));
    expect(isSettingsLocked({ ...office, time_zone: 'UTC' }, noonUtc)).toBe(false);
    expect(isSettingsLocked({ ...office, time_zone: 'Asia/Tokyo' }, noonUtc)).toBe(true);
    expect(isSettingsLocked({ ...office, time_zone: 'America/New_York' }, noonUtc)).toBe(true);
  });

  it('is locked with a schedule missing its times', () => {
    const broken = { days: [0, 1, 2, 3, 4, 5, 6] } as unknown as Schedule;
    expect(isSettingsLocked({ ...settings(broken), time_zone: 'UTC' }, at(5, 10))).toBe(true);
  });

  it('gives the next unlock in the stored time zone', () => {
    // Monday 5 Jan 2026, 20:00 UTC is 05:00 Tuesday in Tokyo: today's window is still ahead there
    const late = new Date(Date.UTC(2026, 0, 5, 20, 0));
    expect(lockClock({ ...settings(OFFICE), time_zone: 'Asia/Tokyo' }, late).getHours()).toBe(5);
    expect(lockClock({ ...settings(OFFICE), time_zone: null }, late)).toBe(late);
  });

  it('is locked with a zone it cannot read', () => {
    expect(isSettingsLocked({ ...settings(OFFICE), time_zone: 'Not/AZone' }, at(5, 10))).toBe(true);
  });

  it('stays locked even when built with VITE_DEV_MODE=true', async () => {
    vi.stubEnv('VITE_DEV_MODE', 'true');
    vi.resetModules();
    const fresh = await import('./schedule');
    expect(fresh.isSettingsLocked(settings(OFFICE), at(5, 18))).toBe(true);
    vi.unstubAllEnvs();
    vi.resetModules();
  });
});

describe('nextUnlockTime', () => {
  it('says today when the window has not started yet', () => {
    expect(nextUnlockTime(OFFICE, at(5, 8))).toBe('today at 9 am');
  });

  it('says tomorrow when the next scheduled day is the next day', () => {
    expect(nextUnlockTime(OFFICE, at(5, 10))).toBe('tomorrow at 9 am');
    expect(nextUnlockTime(OFFICE, at(4, 10))).toBe('tomorrow at 9 am');
    expect(nextUnlockTime({ ...OFFICE, days: [] }, at(10, 10))).toBe('tomorrow at 9 am');
  });

  it('names the day when it is further away', () => {
    expect(nextUnlockTime(OFFICE, at(9, 10))).toBe('Mon at 9 am');
    expect(nextUnlockTime(OFFICE, at(10, 10))).toBe('Mon at 9 am');
  });

  it('wraps to the same day next week', () => {
    expect(nextUnlockTime({ ...OFFICE, days: [1] }, at(5, 10))).toBe('Mon at 9 am');
  });
});

describe('dayKey', () => {
  it('formats the local date as YYYY-MM-DD', () => {
    expect(dayKey(at(5, 23, 59))).toBe('2026-01-05');
    expect(dayKey(new Date(2026, 11, 31))).toBe('2026-12-31');
  });
});
