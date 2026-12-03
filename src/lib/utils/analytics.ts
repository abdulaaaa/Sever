// Turning usage rows into days, weekly averages and weekly totals for the analytics page.
import { dayKey } from './schedule';
import { UNUSED_PREFIX } from './config';
import type { SiteUsageRow, UsageDayRow, PendingUsage, PendingSiteUsage } from '../types';

export const OTHER = 'Other sites';
// Keys of time that is no longer recorded; ignored if the server still has them.
const OLD_EXTRA_PREFIX = 'extra:';
export const UNSPLIT = 'Not broken down'; // time recorded without a site, e.g. before per-site tracking existed

export interface UsageDay {
  key: string;
  date: Date;
  values: Record<string, number>; // seconds per series
  total: number; // seconds, from the same count the daily limit uses
}

export interface UsageData {
  days: UsageDay[];
  series: string[]; // sites with their own series, most used first, then OTHER and UNSPLIT if present
  firstLimit: number; // index of the first day with limit time, or -1
}

interface WeekAverage {
  first: Date; // the week's Sunday
  n: number; // days since the first day with limit time
  values: Record<string, number>; // average seconds per day, per series
  total: number; // average seconds per day
}

export function addDays(d: Date, n: number): Date {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

// One entry per day from start to today. Server rows and time not yet synced
// are added together. The `slots` most-used sites keep their own series; the
// rest are folded into OTHER. Unused window time (`unused:` keys) is taken off
// the total and never shown, and so are old `extra:` keys.
export function buildUsage(
  start: Date,
  today: Date,
  siteRows: SiteUsageRow[],
  totalRows: UsageDayRow[],
  pendingSite: PendingSiteUsage,
  pendingTotal: PendingUsage,
  slots: number
): UsageData {
  const sites: Record<string, Record<string, number>> = {};
  const unused: Record<string, number> = {}; // window time nobody used, per day
  const addSite = (day: string, site: string, secs: number): void => {
    if (site.startsWith(UNUSED_PREFIX)) {
      unused[day] = (unused[day] || 0) + secs;
      return;
    }
    if (site.startsWith(OLD_EXTRA_PREFIX)) return;
    const m = (sites[day] ||= {});
    m[site] = (m[site] || 0) + secs;
  };
  for (const r of siteRows) addSite(r.day, r.site, r.seconds);
  for (const [day, m] of Object.entries(pendingSite)) {
    for (const [site, secs] of Object.entries(m)) addSite(day, site, secs);
  }

  const totals: Record<string, number> = {};
  for (const r of totalRows) totals[r.day] = (totals[r.day] || 0) + r.seconds;
  for (const [day, secs] of Object.entries(pendingTotal)) totals[day] = (totals[day] || 0) + secs;

  const days: UsageDay[] = [];
  const sums: Record<string, number> = {};
  for (let d = start; d <= today; d = addDays(d, 1)) {
    const key = dayKey(d);
    for (const [site, secs] of Object.entries(sites[key] || {}))
      sums[site] = (sums[site] || 0) + secs;
    days.push({ key, date: d, values: {}, total: 0 });
  }
  const named = Object.keys(sums)
    .sort((a, b) => sums[b] - sums[a] || a.localeCompare(b))
    .slice(0, slots);

  for (const day of days) {
    let split = 0;
    for (const [site, secs] of Object.entries(sites[day.key] || {})) {
      const k = named.includes(site) ? site : OTHER;
      day.values[k] = (day.values[k] || 0) + secs;
      split += secs;
    }
    // The day's total is the recorded total, not the sum of the sites: the two
    // are rounded separately when synced and can differ by a few seconds.
    // Unused window time is in the recorded total but isn't real use.
    day.total = Math.max((totals[day.key] || 0) - (unused[day.key] || 0), split);
    const gap = day.total - split;
    if (gap >= 60) day.values[UNSPLIT] = gap;
  }

  const series = [...named];
  if (days.some((d) => d.values[OTHER])) series.push(OTHER);
  if (days.some((d) => d.values[UNSPLIT])) series.push(UNSPLIT);

  return { days, series, firstLimit: days.findIndex((d) => d.total > 0) };
}

// Average per day for week w, where week 0 starts at days[0] (a Sunday).
// Days before the first day with limit time and days after today don't count,
// so the current week divides by the days so far.
export function weekAverage(data: UsageData, w: number): WeekAverage | null {
  const { days, series, firstLimit } = data;
  if (firstLimit < 0 || w < 0 || w * 7 >= days.length) return null;
  const part = days.slice(w * 7, w * 7 + 7).filter((_, i) => w * 7 + i >= firstLimit);
  if (!part.length) return null;
  const avg = (get: (d: UsageDay) => number): number =>
    part.reduce((a, d) => a + get(d), 0) / part.length;

  const values: Record<string, number> = {};
  for (const k of series) values[k] = avg((d) => d.values[k] || 0);
  return { first: days[w * 7].date, n: part.length, values, total: avg((d) => d.total) };
}

// Total for week w, with the same fields as weekAverage but in seconds for
// the whole week. The current week totals the days so far. Days before
// anything was recorded hold no time, so they add nothing.
export function weekTotal(data: UsageData, w: number): WeekAverage | null {
  const { days, series, firstLimit } = data;
  if (firstLimit < 0 || w < 0 || w * 7 >= days.length) return null;
  const part = days.slice(w * 7, w * 7 + 7);
  const n = part.filter((_, i) => w * 7 + i >= firstLimit).length;
  if (!n) return null;
  const sum = (get: (d: UsageDay) => number): number => part.reduce((a, d) => a + get(d), 0);

  const values: Record<string, number> = {};
  for (const k of series) values[k] = sum((d) => d.values[k] || 0);
  return { first: days[w * 7].date, n, values, total: sum((d) => d.total) };
}
