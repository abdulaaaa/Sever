import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fetchPending } from './supa';
import { setSessionStore, chromeStore, type SessionStore } from './store';
import type { Session } from '../types';

const now = () => Math.floor(Date.now() / 1000);
const old = (): Session => ({
  access_token: 'old',
  refresh_token: 'r-old',
  expires_at: now() + 10,
  user: { id: 'u', email: 'a@example.com' }
});

function memory(initial: Session | null): SessionStore & { value: Session | null } {
  const m = {
    value: initial,
    async get() {
      return m.value;
    },
    async set(s: Session) {
      m.value = s;
    },
    async remove() {
      m.value = null;
    }
  };
  return m;
}

let chromeData: Record<string, unknown>;

beforeEach(() => {
  chromeData = {};
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: async () => ({ ...chromeData }),
        set: async (o: Record<string, unknown>) => void Object.assign(chromeData, o),
        remove: async (k: string) => void delete chromeData[k]
      }
    }
  });
});

afterEach(() => {
  setSessionStore(chromeStore);
  vi.unstubAllGlobals();
});

function mockFetch(refreshStatus: number) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes('/auth/v1/token')) {
        return new Response(
          JSON.stringify(
            refreshStatus === 200
              ? {
                  access_token: 'new',
                  refresh_token: 'r-new',
                  expires_in: 3600,
                  user: { id: 'u', email: 'a@example.com' }
                }
              : { error: 'bad' }
          ),
          { status: refreshStatus, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    })
  );
}

describe('pluggable session store', () => {
  it('reads and saves a refreshed session through the set store', async () => {
    const mem = memory(old());
    setSessionStore(mem);
    mockFetch(200);
    await fetchPending();
    expect(mem.value?.access_token).toBe('new');
    expect(chromeData.session).toBeUndefined();
  });

  it('removes the session from the set store when refresh is rejected', async () => {
    const mem = memory(old());
    setSessionStore(mem);
    mockFetch(400);
    await expect(fetchPending()).rejects.toThrow('Session expired');
    expect(mem.value).toBeNull();
  });

  it('uses chrome.storage.local when no store is set', async () => {
    chromeData.session = old();
    mockFetch(200);
    await fetchPending();
    expect((chromeData.session as Session).access_token).toBe('new');

    chromeData.session = old();
    mockFetch(400);
    await expect(fetchPending()).rejects.toThrow('Session expired');
    expect(chromeData.session).toBeUndefined();
  });
});
