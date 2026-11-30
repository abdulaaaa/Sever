import { describe, expect, it } from 'vitest';
import { watchTerms, isWatchScope, watchUrl } from './people';
import { isSiteTarget } from './match';
import { DEFAULT_BLOCKS, DEFAULT_SETTINGS, DEFAULT_FOCUS_CONFIG } from './defaults';
import type { Block, ExtensionState, Settings } from '../types';

const state = (over: Partial<ExtensionState> = {}): ExtensionState => ({
  blocks: DEFAULT_BLOCKS,
  settings: DEFAULT_SETTINGS,
  used: 0,
  limit: 3600,
  out: false,
  web: 0,
  phone: 0,
  held: 0,
  session: null,
  lastError: null,
  syncedAt: null,
  usingDefaults: true,
  focus: null,
  focusConfig: DEFAULT_FOCUS_CONFIG,
  ...over
});

const block = (over: Partial<Block> & Pick<Block, 'id' | 'target'>): Block => ({
  kind: isSiteTarget(over.target) ? 'site' : 'page',
  person: null,
  schedule: null,
  ...over
});

const JANE = block({ id: 'jane', target: 'instagram.com/jane.doe', person: 'Jane Doe' });

describe('watchTerms', () => {
  it('builds terms from the full name, the profile name and extra terms', () => {
    const settings: Settings = { ...DEFAULT_SETTINGS, person_terms: { 'Jane Doe': ['jdoe'] } };
    expect(watchTerms({ blocks: [JANE], settings })).toEqual([
      { person: 'Jane Doe', id: 'jane', term: 'janedoe' },
      { person: 'Jane Doe', id: 'jane', term: 'doejane' },
      { person: 'Jane Doe', id: 'jane', term: 'jdoe' }
    ]);
  });

  it('never uses a first name on its own', () => {
    const blocks = [block({ id: 'a', target: 'x.com', person: 'Jane' })];
    expect(watchTerms({ blocks, settings: DEFAULT_SETTINGS })).toEqual([]);
  });

  it('ignores allow rules and blocks with no person', () => {
    const blocks = [
      { ...JANE, kind: 'allow' as const },
      block({ id: 'b', target: 'x.com/janedoe' })
    ];
    expect(watchTerms({ blocks, settings: DEFAULT_SETTINGS })).toEqual([]);
  });
});

describe('watchTerms cache', () => {
  const settings: Settings = { ...DEFAULT_SETTINGS, person_terms: { 'Jane Doe': ['jdoe'] } };

  it('returns the same array for the same state', () => {
    const blocks = [JANE];
    expect(watchTerms({ blocks, settings })).toBe(watchTerms({ blocks, settings }));
  });

  it('recomputes when the blocks array changes', () => {
    const first = watchTerms({ blocks: [JANE], settings });
    const second = watchTerms({ blocks: [JANE], settings });
    expect(second).not.toBe(first);
    expect(second).toEqual(first);
  });

  it('recomputes when person_terms changes', () => {
    const blocks = [JANE];
    const first = watchTerms({ blocks, settings });
    const next: Settings = { ...settings, person_terms: { 'Jane Doe': ['other'] } };
    const second = watchTerms({ blocks, settings: next });
    expect(second).not.toBe(first);
    expect(second.map((t) => t.term)).toContain('other');
    expect(second.map((t) => t.term)).not.toContain('jdoe');
  });
});

describe('isWatchScope', () => {
  const st = {
    blocks: [block({ id: 'g', target: 'github.com/janedoe', person: 'Jane Doe' })],
    settings: DEFAULT_SETTINGS
  };

  it('covers search engines, budget sites and sites with a blocked person', () => {
    expect(isWatchScope('https://www.google.co.uk/search?q=x', st)).toBe(true);
    expect(isWatchScope('https://duckduckgo.com/', st)).toBe(true);
    expect(isWatchScope('https://www.reddit.com/r/all', st)).toBe(true);
    expect(isWatchScope('https://github.com/', st)).toBe(true);
  });

  it('leaves other sites and invalid addresses out', () => {
    expect(isWatchScope('https://example.com/', st)).toBe(false);
    expect(isWatchScope('not a url', st)).toBe(false);
  });
});

describe('watchUrl', () => {
  const st = { blocks: [JANE], settings: DEFAULT_SETTINGS };

  it('spots a search for a blocked person, allowing for a typo', () => {
    expect(watchUrl('https://www.google.com/search?q=jane+doe', st)?.id).toBe('jane');
    expect(watchUrl('https://www.bing.com/search?q=jane+dae', st)?.id).toBe('jane');
  });

  it('spots a lookalike profile on a watched site', () => {
    expect(watchUrl('https://www.instagram.com/jane_doe2/', st)?.id).toBe('jane');
  });

  it('ignores a first name, other sites and invalid addresses', () => {
    expect(watchUrl('https://www.google.com/search?q=jane', st)).toBeNull();
    expect(watchUrl('https://example.com/jane_doe', st)).toBeNull();
    expect(watchUrl('not a url', st)).toBeNull();
  });

  it('returns null when nobody is blocked', () => {
    expect(watchUrl('https://www.google.com/search?q=jane+doe', state())).toBeNull();
  });
});
