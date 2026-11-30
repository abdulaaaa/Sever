// Schedules and the settings lock.
import { DEV_MODE } from './config';
import type { Schedule, Settings } from '../types';

// ---------- schedules ----------
const mins = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + (m || 0);
};

export function schedActive(s: Schedule | null, date: Date = new Date()): boolean {
  if (!s) return false;
  const days = s.days && s.days.length ? s.days : [0, 1, 2, 3, 4, 5, 6];
  const st = mins(s.start),
    en = mins(s.end);
  const now = date.getHours() * 60 + date.getMinutes();
  const d = date.getDay(),
    y = (d + 6) % 7;
  if (st === en) return days.includes(d);
  if (st < en) return days.includes(d) && now >= st && now < en;
  return (days.includes(d) && now >= st) || (days.includes(y) && now < en);
}

export function timeLabel(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  const n = h % 12 === 0 ? 12 : h % 12;
  return `${n}${m ? ':' + String(m).padStart(2, '0') : ''} ${h < 12 ? 'am' : 'pm'}`;
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function daysLabel(days: number[] | undefined): string {
  const d = [...new Set(days && days.length ? days : [0, 1, 2, 3, 4, 5, 6])].sort();
  const key = d.join('');
  if (key === '0123456') return 'every day';
  if (key === '12345') return 'on weekdays';
  if (key === '06') return 'on weekends';
  return (
    'on ' +
    [1, 2, 3, 4, 5, 6, 0]
      .filter((x) => d.includes(x))
      .map((x) => DAY_NAMES[x])
      .join(', ')
  );
}

export const scheduleLabel = (s: Schedule): string =>
  `${timeLabel(s.start)} to ${timeLabel(s.end)}, ${daysLabel(s.days)}`;

// ---------- settings lock ----------
export function isSettingsLocked(settings: Settings, date: Date = new Date()): boolean {
  if (DEV_MODE) return false; // Dev mode bypasses lock
  if (!settings.settings_unlock_schedule) return false; // No schedule = never locked
  return !schedActive(settings.settings_unlock_schedule, date); // Locked when NOT in unlock window
}

export function nextUnlockTime(schedule: Schedule, now: Date = new Date()): string {
  const days = schedule.days && schedule.days.length ? schedule.days : [0, 1, 2, 3, 4, 5, 6];
  const st = mins(schedule.start);
  const currentDay = now.getDay();
  const currentMins = now.getHours() * 60 + now.getMinutes();

  // Check if unlock is later today
  if (days.includes(currentDay) && currentMins < st) {
    return `today at ${timeLabel(schedule.start)}`;
  }

  // Find the next day in the schedule
  for (let i = 1; i <= 7; i++) {
    const checkDay = (currentDay + i) % 7;
    if (days.includes(checkDay)) {
      const dayName = DAY_NAMES[checkDay];
      if (i === 1) return `tomorrow at ${timeLabel(schedule.start)}`;
      return `${dayName} at ${timeLabel(schedule.start)}`;
    }
  }

  return timeLabel(schedule.start);
}

// ---------- dates and counts ----------
export function dayKey(date: Date = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}
