import type { Session } from '../lib/types';
import type { SessionStore } from '../lib/services/store';

const KEY = 'sever-session';

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

// A SessionStore over sessionStorage: the session lasts for the tab only.
export function webStore(storage: StorageLike): SessionStore {
  return {
    async get() {
      const raw = storage.getItem(KEY);
      if (!raw) return null;
      try {
        const s = JSON.parse(raw) as Partial<Session> | null;
        const ok =
          typeof s?.access_token === 'string' &&
          typeof s.refresh_token === 'string' &&
          typeof s.expires_at === 'number' &&
          typeof s.user?.id === 'string';
        return ok ? (s as Session) : null;
      } catch {
        return null;
      }
    },
    async set(s) {
      storage.setItem(KEY, JSON.stringify(s));
    },
    async remove() {
      storage.removeItem(KEY);
    }
  };
}
