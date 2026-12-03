import { describe, expect, it } from 'vitest';
import { changeLabel, isLoosening, opsFor, planSave, splitPatch, timeLeft } from './queue';
import type { Block, ChangeOp, Schedule, Settings } from '../types';

const sched: Schedule = { start: '09:00', end: '17:00', days: [1, 2, 3, 4, 5] };
const sched2: Schedule = { start: '10:00', end: '17:00', days: [1] };

const base: Settings = { daily_limit_minutes: 60, budget_sites: ['x.com', 'reddit.com'] };
const locked: Settings = { ...base, settings_unlock_schedule: sched };

const blocks: Block[] = [
  { id: 'a', kind: 'site', target: 'x.com', person: null, schedule: null },
  { id: 'b', kind: 'page', target: 'youtube.com/shorts', person: 'Sam', schedule: null },
  { id: 'c', kind: 'allow', target: 'linkedin.com/jobs', person: null, schedule: null }
];

const loose = (op: ChangeOp, s: Settings = base) => isLoosening(op, s, blocks);

describe('isLoosening', () => {
  it('set_limit: raising loosens, lowering does not', () => {
    expect(loose({ op: 'set_limit', minutes: 90 })).toBe(true);
    expect(loose({ op: 'set_limit', minutes: 60 })).toBe(false);
    expect(loose({ op: 'set_limit', minutes: 30 })).toBe(false);
  });
  it('set_delay: shortening loosens, using the default when unset', () => {
    expect(loose({ op: 'set_delay', seconds: 10 })).toBe(true); // default 30
    expect(loose({ op: 'set_delay', seconds: 30 })).toBe(false);
    expect(loose({ op: 'set_delay', seconds: 60 })).toBe(false);
    expect(loose({ op: 'set_delay', seconds: 40 }, { ...base, open_delay_seconds: 50 })).toBe(true);
  });
  it('set_window: lengthening loosens, using the default when unset', () => {
    expect(loose({ op: 'set_window', minutes: 10 })).toBe(true); // default 5
    expect(loose({ op: 'set_window', minutes: 5 })).toBe(false);
    expect(loose({ op: 'set_window', minutes: 2 })).toBe(false);
  });
  it('removals always loosen', () => {
    expect(loose({ op: 'budget_remove', site: 'x.com' })).toBe(true);
    expect(loose({ op: 'term_remove', person: 'Sam', term: 's' })).toBe(true);
    expect(loose({ op: 'focus_site_remove', site: 'x.com' })).toBe(true);
    expect(loose({ op: 'allow_add', target: 'a.com' })).toBe(true);
  });
  it('unlock_schedule: turning the lock on is fine, changing or removing it loosens', () => {
    expect(loose({ op: 'unlock_schedule', schedule: sched })).toBe(false);
    expect(loose({ op: 'unlock_schedule', schedule: null })).toBe(false);
    expect(loose({ op: 'unlock_schedule', schedule: sched2 }, locked)).toBe(true);
    expect(loose({ op: 'unlock_schedule', schedule: null }, locked)).toBe(true);
  });
  it('yt_schedule: loosens only when one is set now', () => {
    expect(loose({ op: 'yt_schedule', schedule: sched })).toBe(false);
    const yt = { ...base, yt_minimize_schedule: sched };
    expect(loose({ op: 'yt_schedule', schedule: null }, yt)).toBe(true);
    expect(loose({ op: 'yt_schedule', schedule: sched2 }, yt)).toBe(true);
  });
  it('time_zone: any change loosens, even filling in an empty one (it moves the window)', () => {
    expect(loose({ op: 'time_zone', tz: 'Europe/London' })).toBe(true);
    expect(loose({ op: 'time_zone', tz: 'Europe/London' }, { ...base, time_zone: '' })).toBe(true);
    expect(
      loose({ op: 'time_zone', tz: 'Europe/London' }, { ...base, time_zone: 'Europe/London' })
    ).toBe(false);
    expect(
      loose({ op: 'time_zone', tz: 'Asia/Tokyo' }, { ...base, time_zone: 'Europe/London' })
    ).toBe(true);
  });
  it('blocks_delete: loosens unless every block is an allow rule', () => {
    expect(loose({ op: 'blocks_delete', ids: ['a'] })).toBe(true);
    expect(loose({ op: 'blocks_delete', ids: ['c', 'b'] })).toBe(true);
    expect(loose({ op: 'blocks_delete', ids: ['c'] })).toBe(false);
    expect(loose({ op: 'blocks_delete', ids: [] })).toBe(false);
  });
  it('block_update: any change loosens, except naming a block with no person', () => {
    expect(loose({ op: 'block_update', id: 'a', updates: { person: 'Kim' } })).toBe(false);
    expect(loose({ op: 'block_update', id: 'b', updates: { person: 'Sam' } })).toBe(false);
    expect(loose({ op: 'block_update', id: 'b', updates: { person: 'Samuel' } })).toBe(true);
    expect(loose({ op: 'block_update', id: 'b', updates: { person: null } })).toBe(true);
    expect(loose({ op: 'block_update', id: 'a', updates: { schedule: sched } })).toBe(true);
    expect(loose({ op: 'block_update', id: 'a', updates: { target: 'y.com' } })).toBe(true);
    expect(
      loose({ op: 'block_update', id: 'a', updates: { person: 'Kim', target: 'y.com' } })
    ).toBe(true);
    expect(loose({ op: 'block_update', id: 'a', updates: { target: 'x.com' } })).toBe(false);
    expect(loose({ op: 'block_update', id: 'zzz', updates: { target: 'y.com' } })).toBe(false);
  });
});

describe('opsFor', () => {
  it('gives one budget_remove per removed site and nothing for added ones', () => {
    expect(opsFor({ budget_sites: ['x.com', 'new.com'] }, base)).toEqual([
      { op: 'budget_remove', site: 'reddit.com' }
    ]);
    expect(opsFor({ budget_sites: ['x.com', 'reddit.com', 'new.com'] }, base)).toEqual([]);
    expect(opsFor({ budget_sites: [] }, base)).toEqual([
      { op: 'budget_remove', site: 'x.com' },
      { op: 'budget_remove', site: 'reddit.com' }
    ]);
  });
  it('turns scalar changes into ops and skips unchanged values', () => {
    expect(opsFor({ daily_limit_minutes: 90 }, base)).toEqual([{ op: 'set_limit', minutes: 90 }]);
    expect(opsFor({ daily_limit_minutes: 60 }, base)).toEqual([]);
    expect(opsFor({ open_delay_seconds: 10 }, base)).toEqual([{ op: 'set_delay', seconds: 10 }]);
    expect(opsFor({ open_delay_seconds: 30 }, base)).toEqual([]);
    expect(opsFor({ access_window_minutes: 10 }, base)).toEqual([
      { op: 'set_window', minutes: 10 }
    ]);
    expect(opsFor({ access_window_minutes: 5 }, base)).toEqual([]);
  });
  it('handles removed terms and focus sites', () => {
    const s = {
      ...base,
      person_terms: { Sam: ['sam1', 'sam2'], Kim: ['k'] },
      focus_config: { sites: ['a.com', 'b.com'] }
    };
    expect(opsFor({ person_terms: { Sam: ['sam1', 'new'] } }, s)).toEqual([
      { op: 'term_remove', person: 'Sam', term: 'sam2' },
      { op: 'term_remove', person: 'Kim', term: 'k' }
    ]);
    expect(opsFor({ focus_config: { sites: ['b.com', 'c.com'] } }, s)).toEqual([
      { op: 'focus_site_remove', site: 'a.com' }
    ]);
    expect(opsFor({ focus_config: { minutes: 20 } }, s)).toEqual([]);
  });
  it('handles schedules and time zone', () => {
    expect(opsFor({ settings_unlock_schedule: sched }, base)).toEqual([
      { op: 'unlock_schedule', schedule: sched }
    ]);
    expect(opsFor({ settings_unlock_schedule: { ...sched } }, locked)).toEqual([]);
    expect(opsFor({ settings_unlock_schedule: null }, locked)).toEqual([
      { op: 'unlock_schedule', schedule: null }
    ]);
    expect(opsFor({ yt_minimize_schedule: null }, base)).toEqual([]);
    expect(opsFor({ yt_minimize_schedule: sched }, base)).toEqual([
      { op: 'yt_schedule', schedule: sched }
    ]);
    expect(opsFor({ time_zone: 'Asia/Tokyo' }, base)).toEqual([
      { op: 'time_zone', tz: 'Asia/Tokyo' }
    ]);
    expect(opsFor({ time_zone: 'Asia/Tokyo' }, { ...base, time_zone: 'Asia/Tokyo' })).toEqual([]);
  });
});

describe('planSave', () => {
  const cases: [string, ChangeOp, boolean][] = [
    ['raise limit', { op: 'set_limit', minutes: 90 }, true],
    ['lower limit', { op: 'set_limit', minutes: 30 }, false],
    ['shorten wait', { op: 'set_delay', seconds: 5 }, true],
    ['raise wait', { op: 'set_delay', seconds: 60 }, false],
    ['lengthen window', { op: 'set_window', minutes: 20 }, true],
    ['shorten window', { op: 'set_window', minutes: 2 }, false],
    ['remove site', { op: 'budget_remove', site: 'x.com' }, true],
    ['remove block', { op: 'blocks_delete', ids: ['a'] }, true],
    ['remove allow rule', { op: 'blocks_delete', ids: ['c'] }, false],
    ['add allow rule', { op: 'allow_add', target: 'a.com' }, true],
    ['rename person', { op: 'block_update', id: 'b', updates: { person: 'Samuel' } }, true],
    ['clear person', { op: 'block_update', id: 'b', updates: { person: null } }, true],
    ['name a block', { op: 'block_update', id: 'a', updates: { person: 'Kim' } }, false],
    ['remove term', { op: 'term_remove', person: 'Sam', term: 's' }, true],
    ['remove focus site', { op: 'focus_site_remove', site: 'x.com' }, true],
    ['change lock', { op: 'unlock_schedule', schedule: sched2 }, true],
    ['change yt schedule', { op: 'yt_schedule', schedule: null }, true],
    ['change time zone', { op: 'time_zone', tz: 'Asia/Tokyo' }, true]
  ];
  const s: Settings = {
    ...locked,
    yt_minimize_schedule: sched,
    time_zone: 'Europe/London'
  };
  for (const [name, op, loosens] of cases) {
    it(`${name}: ${loosens ? 'queued while locked, direct when unlocked' : 'direct either way'}`, () => {
      expect(planSave([op], s, blocks, true)).toEqual(
        loosens ? { now: [], queue: [op] } : { now: [op], queue: [] }
      );
      expect(planSave([op], s, blocks, false)).toEqual({ now: [op], queue: [] });
    });
  }
  it('splits a mixed save', () => {
    const a: ChangeOp = { op: 'set_limit', minutes: 30 };
    const b: ChangeOp = { op: 'budget_remove', site: 'x.com' };
    expect(planSave([a, b], s, blocks, true)).toEqual({ now: [a], queue: [b] });
  });
});

describe('changeLabel', () => {
  it('writes plain English', () => {
    expect(changeLabel({ op: 'set_limit', minutes: 90 }, blocks)).toBe(
      'Raise the daily limit to 90 minutes'
    );
    expect(changeLabel({ op: 'budget_remove', site: 'x.com' }, blocks)).toBe(
      'Remove x.com from the daily-limit sites'
    );
    expect(changeLabel({ op: 'unlock_schedule', schedule: null }, blocks)).toBe(
      'Turn off the settings lock'
    );
    expect(changeLabel({ op: 'unlock_schedule', schedule: sched }, blocks)).toBe(
      'Change the settings lock schedule'
    );
    expect(changeLabel({ op: 'blocks_delete', ids: ['a', 'b'] }, blocks)).toBe('Delete 2 blocks');
    expect(changeLabel({ op: 'blocks_delete', ids: ['a'] }, blocks)).toBe(
      'Delete the block on x.com'
    );
    expect(changeLabel({ op: 'allow_add', target: 'linkedin.com/jobs' }, blocks)).toBe(
      'Always allow linkedin.com/jobs'
    );
  });
  it('labels every op', () => {
    const ops: ChangeOp[] = [
      { op: 'set_delay', seconds: 5 },
      { op: 'set_window', minutes: 10 },
      { op: 'term_remove', person: 'Sam', term: 's' },
      { op: 'focus_site_remove', site: 'x.com' },
      { op: 'yt_schedule', schedule: null },
      { op: 'yt_schedule', schedule: sched },
      { op: 'time_zone', tz: 'Asia/Tokyo' },
      { op: 'block_update', id: 'b', updates: { person: null } },
      { op: 'block_update', id: 'zzz', updates: { target: 'q.com' } }
    ];
    for (const op of ops) expect(changeLabel(op, blocks).length).toBeGreaterThan(5);
  });
});

describe('splitPatch', () => {
  const split = (patch: Partial<Settings>, s: Settings = locked) => {
    const { queue } = planSave(opsFor(patch, s), s, blocks, true);
    return { queue, save: splitPatch(patch, queue, s) };
  };
  it('keeps a removed site until it applies, and saves the added one now', () => {
    const { queue, save } = split({ budget_sites: ['x.com', 'new.com'] });
    expect(queue).toEqual([{ op: 'budget_remove', site: 'reddit.com' }]);
    expect(save).toEqual({ budget_sites: ['x.com', 'new.com', 'reddit.com'] });
  });
  it('drops a queued scalar and keeps a tightening one', () => {
    expect(split({ daily_limit_minutes: 90, open_delay_seconds: 60 }).save).toEqual({
      open_delay_seconds: 60
    });
  });
  it('drops a queued schedule change', () => {
    expect(split({ settings_unlock_schedule: null }).save).toEqual({});
  });
  it('puts queued terms and focus sites back', () => {
    const s = {
      ...locked,
      person_terms: { Sam: ['a', 'b'] },
      focus_config: { sites: ['bbc.co.uk'] }
    };
    const { save } = split(
      { person_terms: { Sam: ['a', 'c'] }, focus_config: { sites: [], minutes: 5 } },
      s
    );
    expect(save).toEqual({
      person_terms: { Sam: ['a', 'c', 'b'] },
      focus_config: { sites: ['bbc.co.uk'], minutes: 5 }
    });
  });
  it('leaves the patch alone when nothing is queued', () => {
    const patch = { budget_sites: ['x.com'] };
    expect(splitPatch(patch, [], locked)).toEqual(patch);
  });
});

describe('timeLeft', () => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  const at = (ms: number) => new Date(now + ms).toISOString();
  it('formats hours and minutes', () => {
    expect(timeLeft(at(23 * 3600e3 + 10 * 60e3), now)).toBe('applies in 23 h 10 min');
    expect(timeLeft(at(45 * 60e3), now)).toBe('applies in 45 min');
    expect(timeLeft(at(2 * 3600e3), now)).toBe('applies in 2 h');
  });
  it('says shortly when due', () => {
    expect(timeLeft(at(-1000), now)).toBe('applies shortly');
    expect(timeLeft('nonsense', now)).toBe('applies shortly');
  });
});
