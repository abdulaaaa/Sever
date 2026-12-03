import { describe, expect, it } from 'vitest';
import { buildUsage, weekAverage, weekTotal } from './analytics';
import { UNUSED_PREFIX } from './config';
import type { SiteUsageRow, UsageDayRow } from '../types';

// Monday 28 September to Wednesday 7 October 2026: one full week and three days.
const START = new Date(2026, 8, 28);
const TODAY = new Date(2026, 9, 7);

const SITE_ROWS: SiteUsageRow[] = [
  { day: '2026-09-30', site: 'linkedin.com', seconds: 120 },
  { day: '2026-09-30', site: 'extra:a.example', seconds: 540 },
  { day: '2026-09-30', site: 'extra:phone:b.example', seconds: 200 },
  { day: '2026-10-06', site: 'extra:a.example', seconds: 900 }
];
const TOTAL_ROWS: UsageDayRow[] = [{ day: '2026-09-30', seconds: 120 }];
const PENDING_SITE = {
  '2026-09-30': { 'extra:a.example': 60, 'extra:phone:a.example': 300 }
};

const build = () => buildUsage(START, TODAY, SITE_ROWS, TOTAL_ROWS, PENDING_SITE, {}, 7);

const noExtra = (data: ReturnType<typeof build>): void => {
  expect(data.series.some((k) => k.startsWith('extra:'))).toBe(false);
  for (const d of data.days)
    expect(Object.keys(d.values).some((k) => k.startsWith('extra:'))).toBe(false);
};

describe('buildUsage', () => {
  it('makes one entry per day from the start to today', () => {
    const { days } = build();
    expect(days).toHaveLength(10);
    expect(days[0].key).toBe('2026-09-28');
    expect(days[9].key).toBe('2026-10-07');
  });

  it('ignores old extra: keys from server rows and pending usage', () => {
    const data = build();
    const day = data.days[2];
    expect(data.series).toEqual(['linkedin.com']);
    expect(day.values).toEqual({ 'linkedin.com': 120 });
    expect(day.total).toBe(120);
    noExtra(data);
  });

  it('gives a day with only old extra: time no data', () => {
    const day = build().days[8];
    expect(day.total).toBe(0);
    expect(day.values).toEqual({});
  });

  it('finds the first day with limit time', () => {
    expect(build().firstLimit).toBe(2);
    expect(buildUsage(START, TODAY, [SITE_ROWS[3]], [], {}, {}, 7).firstLimit).toBe(-1);
    expect(buildUsage(START, TODAY, [], [], {}, {}, 7).firstLimit).toBe(-1);
  });

  it('counts limited phone time as limit time, once', () => {
    // phone_event adds Instagram phone time to both site_usage and the usage total.
    const data = buildUsage(
      START,
      TODAY,
      [
        { day: '2026-09-30', site: 'reddit.com', seconds: 600 },
        { day: '2026-09-30', site: 'phone:instagram.com', seconds: 400 }
      ],
      [{ day: '2026-09-30', seconds: 1000 }],
      {},
      {},
      7
    );
    const day = data.days[2];
    expect(data.series).toContain('phone:instagram.com');
    expect(day.values).toEqual({ 'reddit.com': 600, 'phone:instagram.com': 400 });
    expect(day.total).toBe(1000);
  });
});

describe('buildUsage with unused window time', () => {
  const U = UNUSED_PREFIX + 'linkedin.com';

  it('leaves unused time out of the total and the series', () => {
    const rows: SiteUsageRow[] = [
      { day: '2026-09-30', site: 'linkedin.com', seconds: 180 },
      { day: '2026-09-30', site: 'x.com', seconds: 90 },
      { day: '2026-09-30', site: U, seconds: 120 }
    ];
    const data = buildUsage(
      START,
      TODAY,
      rows,
      [{ day: '2026-09-30', seconds: 480 }],
      { '2026-09-30': { 'x.com': 90, [U]: 0 } },
      {},
      7
    );
    const day = data.days[2];
    expect(day.values).toEqual({ 'linkedin.com': 180, 'x.com': 180 });
    expect(day.total).toBe(360);
    expect(data.series).toEqual(['linkedin.com', 'x.com']);
  });

  it('subtracts unsynced unused time too', () => {
    const data = buildUsage(
      START,
      TODAY,
      [{ day: '2026-09-30', site: 'x.com', seconds: 100 }],
      [{ day: '2026-09-30', seconds: 100 }],
      { '2026-09-30': { [U]: 300 } },
      { '2026-09-30': 300 },
      7
    );
    expect(data.days[2].total).toBe(100);
    expect(data.series).toEqual(['x.com']);
  });

  it('does not count a day with only unused time as a limit day', () => {
    const data = buildUsage(
      START,
      TODAY,
      [{ day: '2026-09-30', site: U, seconds: 120 }],
      [{ day: '2026-09-30', seconds: 120 }],
      {},
      {},
      7
    );
    expect(data.days[2].total).toBe(0);
    expect(data.firstLimit).toBe(-1);
    expect(data.series).toEqual([]);
  });
});

describe('weekAverage', () => {
  it('averages over the days since the first limit day', () => {
    const data = build();
    const week = weekAverage(data, 0)!;
    expect(week.n).toBe(5);
    expect(week.total).toBe(24);
    expect(week.values).toEqual({ 'linkedin.com': 24 });
    expect(Object.keys(week).sort()).toEqual(['first', 'n', 'total', 'values']);
  });

  it('divides the current week by the days so far', () => {
    const week = weekAverage(build(), 1)!;
    expect(week.n).toBe(3);
    expect(week.total).toBe(0);
    expect(week.values).toEqual({ 'linkedin.com': 0 });
  });

  it('counts weeks from the first limit day, not from old extra: time', () => {
    const data = buildUsage(
      START,
      TODAY,
      [
        { day: '2026-09-28', site: 'extra:a.example', seconds: 700 },
        { day: '2026-10-01', site: 'reddit.com', seconds: 400 }
      ],
      [{ day: '2026-10-01', seconds: 400 }],
      {},
      {},
      7
    );
    const week = weekAverage(data, 0)!;
    expect(week.n).toBe(4);
    expect(week.total).toBe(100);
    expect(week.values).toEqual({ 'reddit.com': 100 });
  });

  it('returns null outside the range or without limit time', () => {
    expect(weekAverage(build(), 2)).toBeNull();
    expect(weekAverage(build(), -1)).toBeNull();
    expect(weekAverage(buildUsage(START, TODAY, [], [], {}, {}, 7), 0)).toBeNull();
    expect(weekAverage(buildUsage(START, TODAY, [SITE_ROWS[3]], [], {}, {}, 7), 1)).toBeNull();
  });
});

describe('weekTotal', () => {
  it('adds up the whole week, per site and in total', () => {
    const week = weekTotal(build(), 0)!;
    expect(week.n).toBe(5);
    expect(week.total).toBe(120);
    expect(week.values).toEqual({ 'linkedin.com': 120 });
    expect(Object.keys(week).sort()).toEqual(['first', 'n', 'total', 'values']);
  });

  it('totals the current week over the days so far', () => {
    const week = weekTotal(build(), 1)!;
    expect(week.n).toBe(3);
    expect(week.total).toBe(0);
  });

  it('is the average times the days counted when every day was recorded', () => {
    const data = buildUsage(
      START,
      TODAY,
      [],
      [
        '2026-09-28',
        '2026-09-29',
        '2026-09-30',
        '2026-10-01',
        '2026-10-02',
        '2026-10-03',
        '2026-10-04'
      ].map((day, i) => ({ day, seconds: 60 * (i + 1) })),
      {},
      {},
      7
    );
    expect(weekTotal(data, 0)!.total).toBe(weekAverage(data, 0)!.total * 7);
  });

  it('returns null outside the range or without limit time', () => {
    expect(weekTotal(build(), 2)).toBeNull();
    expect(weekTotal(build(), -1)).toBeNull();
    expect(weekTotal(buildUsage(START, TODAY, [], [], {}, {}, 7), 0)).toBeNull();
  });
});
