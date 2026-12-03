// The 24-hour queue: which changes loosen Sever, and how a save is split between changes that
// apply at once and changes that wait. The SQL guard in supabase/queue.sql follows the same table.
//
// Not everything goes through ops. Changes that only ever tighten and have no op (adding a
// daily-limit site, a term or a lock-in site, inserting a page or site block) are outside the
// queue: the Options page saves those directly, as before.
import { openDelay } from './gate';
import { windowMinutes } from './window';
import type { Block, ChangeOp, Settings } from '../types';

const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// Whether a change loosens Sever, judged against the current settings and blocks.
export function isLoosening(op: ChangeOp, settings: Settings, blocks: Block[]): boolean {
  switch (op.op) {
    case 'set_limit':
      return op.minutes > settings.daily_limit_minutes;
    case 'set_delay':
      return op.seconds < openDelay(settings);
    case 'set_window':
      return op.minutes > windowMinutes(settings);
    case 'budget_remove':
    case 'term_remove':
    case 'focus_site_remove':
    case 'allow_add':
      return true;
    case 'unlock_schedule':
      return !!settings.settings_unlock_schedule;
    case 'yt_schedule':
      return !!settings.yt_minimize_schedule;
    case 'time_zone':
      // Any change moves the unlock window, even filling in an empty zone.
      return (op.tz || null) !== (settings.time_zone || null);
    case 'blocks_delete':
      return blocks.some((b) => op.ids.includes(b.id) && b.kind !== 'allow');
    case 'block_update': {
      const block = blocks.find((b) => b.id === op.id);
      if (!block) return false;
      const rec = block as unknown as Record<string, unknown>;
      return Object.entries(op.updates).some(([key, value]) => {
        if (same(rec[key], value)) return false;
        // giving a name to a block that had none only tightens
        if (key === 'person' && !block.person && typeof value === 'string' && value) return false;
        return true;
      });
    }
  }
}

// An Options settings patch as ops, one for each part that changed. Additions to the lists
// give nothing (see the top of the file).
export function opsFor(patch: Partial<Settings>, settings: Settings): ChangeOp[] {
  const ops: ChangeOp[] = [];
  if (
    patch.daily_limit_minutes !== undefined &&
    patch.daily_limit_minutes !== settings.daily_limit_minutes
  )
    ops.push({ op: 'set_limit', minutes: patch.daily_limit_minutes });
  if (patch.open_delay_seconds !== undefined) {
    const seconds = openDelay({ ...settings, open_delay_seconds: patch.open_delay_seconds });
    if (seconds !== openDelay(settings)) ops.push({ op: 'set_delay', seconds });
  }
  if (patch.access_window_minutes !== undefined) {
    const minutes = windowMinutes({
      ...settings,
      access_window_minutes: patch.access_window_minutes
    });
    if (minutes !== windowMinutes(settings)) ops.push({ op: 'set_window', minutes });
  }
  if (patch.budget_sites) {
    const keep = new Set(patch.budget_sites);
    for (const site of settings.budget_sites)
      if (!keep.has(site)) ops.push({ op: 'budget_remove', site });
  }
  if (patch.person_terms) {
    for (const [person, terms] of Object.entries(settings.person_terms ?? {})) {
      const keep = new Set(patch.person_terms[person] ?? []);
      for (const term of terms) if (!keep.has(term)) ops.push({ op: 'term_remove', person, term });
    }
  }
  if (patch.focus_config?.sites) {
    const keep = new Set(patch.focus_config.sites);
    for (const site of settings.focus_config?.sites ?? [])
      if (!keep.has(site)) ops.push({ op: 'focus_site_remove', site });
  }
  if (
    'settings_unlock_schedule' in patch &&
    !same(patch.settings_unlock_schedule, settings.settings_unlock_schedule)
  )
    ops.push({ op: 'unlock_schedule', schedule: patch.settings_unlock_schedule ?? null });
  if (
    'yt_minimize_schedule' in patch &&
    !same(patch.yt_minimize_schedule, settings.yt_minimize_schedule)
  )
    ops.push({ op: 'yt_schedule', schedule: patch.yt_minimize_schedule ?? null });
  if ('time_zone' in patch && (patch.time_zone ?? null) !== (settings.time_zone ?? null))
    ops.push({ op: 'time_zone', tz: patch.time_zone ?? null });
  return ops;
}

// Splits a save: what applies at once and what waits 24 hours. `locked` means the settings
// lock is on right now (outside the unlock window).
export function planSave(
  ops: ChangeOp[],
  settings: Settings,
  blocks: Block[],
  locked: boolean
): { now: ChangeOp[]; queue: ChangeOp[] } {
  const now: ChangeOp[] = [];
  const queue: ChangeOp[] = [];
  for (const op of ops) (locked && isLoosening(op, settings, blocks) ? queue : now).push(op);
  return { now, queue };
}

// The part of a settings patch that can be saved now: the queued parts are taken back out, so
// a removed site, term or lock-in site stays until its change applies. Anything else in the
// patch (additions, tightening changes) goes through.
export function splitPatch(
  patch: Partial<Settings>,
  queued: ChangeOp[],
  settings: Settings
): Partial<Settings> {
  const save: Partial<Settings> = { ...patch };
  const held = (kind: ChangeOp['op']) => queued.filter((o) => o.op === kind);
  const scalar: [ChangeOp['op'], keyof Settings][] = [
    ['set_limit', 'daily_limit_minutes'],
    ['set_delay', 'open_delay_seconds'],
    ['set_window', 'access_window_minutes'],
    ['unlock_schedule', 'settings_unlock_schedule'],
    ['yt_schedule', 'yt_minimize_schedule'],
    ['time_zone', 'time_zone']
  ];
  for (const [kind, key] of scalar) if (held(kind).length) delete save[key];
  const sites = held('budget_remove').flatMap((o) => (o.op === 'budget_remove' ? [o.site] : []));
  if (patch.budget_sites && sites.length)
    save.budget_sites = [
      ...patch.budget_sites,
      ...sites.filter((s) => settings.budget_sites.includes(s))
    ];
  const terms = held('term_remove');
  if (patch.person_terms && terms.length) {
    const next: Record<string, string[]> = {};
    for (const [person, list] of Object.entries(patch.person_terms)) next[person] = [...list];
    for (const o of terms) if (o.op === 'term_remove') (next[o.person] ??= []).push(o.term);
    save.person_terms = next;
  }
  const focus = held('focus_site_remove').flatMap((o) =>
    o.op === 'focus_site_remove' ? [o.site] : []
  );
  if (patch.focus_config && focus.length)
    save.focus_config = {
      ...patch.focus_config,
      sites: [...(patch.focus_config.sites ?? []), ...focus]
    };
  return save;
}

// "applies in 23 h 10 min" for the Pending changes card.
export function timeLeft(applyAfter: string, now: number = Date.now()): string {
  const ms = Date.parse(applyAfter) - now;
  if (!(ms > 0)) return 'applies shortly';
  const mins = Math.ceil(ms / 60000);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return 'applies in ' + [h ? `${h} h` : '', m ? `${m} min` : ''].filter(Boolean).join(' ');
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

// A short plain-English line for the Pending changes card. Queued changes are loosening, so
// the wording leans that way.
export function changeLabel(op: ChangeOp, blocks: Block[]): string {
  switch (op.op) {
    case 'set_limit':
      return `Raise the daily limit to ${plural(op.minutes, 'minute')}`;
    case 'set_delay':
      return `Shorten the open wait to ${plural(op.seconds, 'second')}`;
    case 'set_window':
      return `Lengthen the access window to ${plural(op.minutes, 'minute')}`;
    case 'budget_remove':
      return `Remove ${op.site} from the daily-limit sites`;
    case 'term_remove':
      return `Stop watching for "${op.term}" for ${op.person}`;
    case 'focus_site_remove':
      return `Remove ${op.site} from the lock-in sites`;
    case 'unlock_schedule':
      return op.schedule ? 'Change the settings lock schedule' : 'Turn off the settings lock';
    case 'yt_schedule':
      return op.schedule
        ? 'Change the YouTube minimize schedule'
        : 'Turn off the YouTube minimize schedule';
    case 'time_zone':
      return op.tz ? `Change the time zone to ${op.tz}` : 'Clear the time zone';
    case 'blocks_delete': {
      const found = blocks.filter((b) => op.ids.includes(b.id));
      if (op.ids.length === 1 && found[0]) return `Delete the block on ${found[0].target}`;
      return `Delete ${plural(op.ids.length, 'block')}`;
    }
    case 'allow_add':
      return `Always allow ${op.target}`;
    case 'block_update': {
      const block = blocks.find((b) => b.id === op.id);
      const where = block ? ` on ${block.target}` : '';
      if (Object.keys(op.updates).every((k) => k === 'person'))
        return op.updates.person
          ? `Rename the person for the block${where}`
          : `Clear the person for the block${where}`;
      return `Change the block${where}`;
    }
  }
}
