import { describe, expect, it } from 'vitest';
import { GROUPS, sectionFrom } from './nav';

describe('sectionFrom', () => {
  it('opens every section in the sidebar from its address', () => {
    for (const g of GROUPS) for (const i of g.items) expect(sectionFrom('#' + i.id)).toBe(i.id);
  });

  it('falls back to the overview', () => {
    for (const hash of ['', '#', '#nope', '#toString']) expect(sectionFrom(hash)).toBe('overview');
  });
});
