// The sidebar shared by Settings and Analytics. Settings shows one section at a time, picked by
// the address: options/index.html#limit.
export const GROUPS = [
  { title: '', items: [{ id: 'overview', label: 'Overview', icon: 'home' }] },
  {
    title: 'Time',
    items: [
      { id: 'limit', label: 'Daily limit', icon: 'clock' },
      { id: 'lockin', label: 'Lock-in mode', icon: 'target' },
      { id: 'youtube', label: 'Minimize YouTube', icon: 'play' }
    ]
  },
  {
    title: 'Blocks',
    items: [
      { id: 'always', label: 'Always blocked', icon: 'ban' },
      { id: 'scheduled', label: 'Scheduled', icon: 'calendar' },
      { id: 'people', label: 'People', icon: 'user' },
      { id: 'allowed', label: 'Always allowed', icon: 'check' }
    ]
  },
  { title: 'Protection', items: [{ id: 'lock', label: 'Settings lock', icon: 'lock' }] }
] as const;

export type Section = (typeof GROUPS)[number]['items'][number]['id'];

const IDS: string[] = GROUPS.flatMap((g) => g.items.map((i) => i.id));

// "#limit" -> "limit"; anything unknown opens the overview.
export function sectionFrom(hash: string): Section {
  const id = hash.replace(/^#/, '');
  return (IDS.includes(id) ? id : 'overview') as Section;
}
