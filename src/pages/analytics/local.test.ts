import { afterEach, describe, expect, it, vi } from 'vitest';
import { readLocal } from './local';

afterEach(() => vi.unstubAllGlobals());

describe('readLocal', () => {
  it('returns {} when chrome is undefined', async () => {
    vi.stubGlobal('chrome', undefined);
    expect(await readLocal(['a'])).toEqual({});
  });

  it('returns {} when chrome has no storage.local', async () => {
    vi.stubGlobal('chrome', {});
    expect(await readLocal(['a'])).toEqual({});
    vi.stubGlobal('chrome', { storage: {} });
    expect(await readLocal(['a'])).toEqual({});
  });

  it('returns the stored keys when chrome.storage.local exists', async () => {
    const get = vi.fn(async () => ({ a: 1 }));
    vi.stubGlobal('chrome', { storage: { local: { get } } });
    expect(await readLocal(['a'])).toEqual({ a: 1 });
    expect(get).toHaveBeenCalledWith(['a']);
  });
});
