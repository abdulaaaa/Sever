// Turning usage rows into days, weekly averages and weekly totals for the analytics page.
import { dayKey } from './schedule';
import { UNUSED_PREFIX } from './config';
import type { SiteUsageRow, UsageDayRow, PendingUsage, PendingSiteUsage } from '../types';

export const OTHER = 'Other sites';
export const UNSPLIT = 'Not broken down'; // time recorded without a site, e.g. before per-site tracking existed

export interface UsageDay {
  key: string;
  date: Date;
  values: Record<string, number>; // seconds per series
  total: number; // seconds, from the same count the daily limit uses
  extra: Record<string, number>; // seconds per tracked-only site, not part of total
  totalAll: number; // total plus the tracked-only sites
}

export interface UsageData {
  days: UsageDay[];
  series: string[]; // sites with their own series, most used first, then OTHER and UNSPLIT if present
  extra: string[]; // site keys of the tracked-only sites, kept apart from series
  firstData: number; // index of the first day with any time recorded, or -1
  firstLimit: number; // index of the first day with limit time, or -1
}

interface WeekAverage {
  first: Date; // the week's Sunday
  n: number; // days since the first recorded day
  values: Record<string, number>; // average seconds per day, per series
  total: number; // average seconds per day
  extra: Record<string, number>; // average seconds per day, per tracked-only site
  totalAll: number; // average seconds per day, tracked-only sites included
}

export function addDays(d: Date, n: number): Date {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

// One entry per day from start to today. Server rows and time not yet synced
// are added together. The `slots` most-used sites keep their own series; the
// rest are folded into OTHER. Sites in `extra` don't count against the daily
// limit, so they stay out of the series and the total. Unused window time
// (`unused:` keys) is taken off the total and never shown.
export function buildUsage(
  start: Date,
  today: Date,
  siteRows: SiteUsageRow[],
  totalRows: UsageDayRow[],
  pendingSite: PendingSiteUsage,
  pendingTotal: PendingUsage,
  slots: number,
  extra: string[] = []
): UsageData {
  const sites: Record<string, Record<string, number>> = {};
  const extras: Record<string, Record<string, number>> = {};
  const unused: Record<string, number> = {}; // window time nobody used, per day
  const addSite = (day: string, site: string, secs: number): void => {
    if (site.startsWith(UNUSED_PREFIX)) {
      unused[day] = (unused[day] || 0) + secs;
      return;
    }
    const m = ((extra.includes(site) ? extras : sites)[day] ||= {});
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
    days.push({ key, date: d, values: {}, total: 0, extra: extras[key] || {}, totalAll: 0 });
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
    day.totalAll = day.total + Object.values(day.extra).reduce((a, b) => a + b, 0);
  }

  const series = [...named];
  if (days.some((d) => d.values[OTHER])) series.push(OTHER);
  if (days.some((d) => d.values[UNSPLIT])) series.push(UNSPLIT);

  const first = (get: (d: UsageDay) => number): number => days.findIndex((d) => get(d) > 0);
  return {
    days,
    series,
    extra,
    firstData: first((d) => d.totalAll),
    firstLimit: first((d) => d.total)
  };
}

// Average per day for week w, where week 0 starts at days[0] (a Sunday).
// Days before the first recorded day and days after today don't count, so
// the current week divides by the days so far. Limit time and each
// tracked-only site count from their own first day, so none is averaged over
// days when it wasn't being recorded yet.
export function weekAverage(data: UsageData, w: number): WeekAverage | null {
  const { days, series, extra, firstData, firstLimit } = data;
  if (firstData < 0 || w < 0 || w * 7 >= days.length) return null;
  const since = (first: number): UsageDay[] =>
    first < 0 ? [] : days.slice(w * 7, w * 7 + 7).filter((_, i) => w * 7 + i >= first);
  const avg = (part: UsageDay[], get: (d: UsageDay) => number): number =>
    part.length ? part.reduce((a, d) => a + get(d), 0) / part.length : 0;

  const n = since(firstData).length;
  if (!n) return null;
  const limit = since(firstLimit);
  const values: Record<string, number> = {};
  for (const k of series) values[k] = avg(limit, (d) => d.values[k] || 0);
  const extras: Record<string, number> = {};
  for (const k of extra) {
    const tracked = since(days.findIndex((d) => d.extra[k] > 0));
    extras[k] = avg(tracked, (d) => d.extra[k] || 0);
  }
  const total = avg(limit, (d) => d.total);
  return {
    first: days[w * 7].date,
    n,
    values,
    total,
    extra: extras,
    totalAll: total + Object.values(extras).reduce((a, b) => a + b, 0)
  };
}

// Total for week w, with the same fields as weekAverage but in seconds for
// the whole week. The current week totals the days so far. Days before
// anything was recorded hold no time, so they add nothing.
export function weekTotal(data: UsageData, w: number): WeekAverage | null {
  const { days, series, extra, firstData } = data;
  if (firstData < 0 || w < 0 || w * 7 >= days.length) return null;
  const part = days.slice(w * 7, w * 7 + 7);
  const n = part.filter((_, i) => w * 7 + i >= firstData).length;
  if (!n) return null;
  const sum = (get: (d: UsageDay) => number): number => part.reduce((a, d) => a + get(d), 0);

  const values: Record<string, number> = {};
  for (const k of series) values[k] = sum((d) => d.values[k] || 0);
  const extras: Record<string, number> = {};
  for (const k of extra) extras[k] = sum((d) => d.extra[k] || 0);
  return {
    first: days[w * 7].date,
    n,
    values,
    total: sum((d) => d.total),
    extra: extras,
    totalAll: sum((d) => d.totalAll)
  };
}
