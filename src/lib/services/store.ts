// Where the session is kept. The extension uses chrome.storage.local; other hosts can plug in their own.
import type { Session } from '../types';

export interface SessionStore {
  get(): Promise<Session | null>;
  set(s: Session): Promise<void>;
  remove(): Promise<void>;
}

export const chromeStore: SessionStore = {
  async get() {
    const { session } = (await chrome.storage.local.get('session')) as { session?: Session };
    return session || null;
  },
  async set(s) {
    await chrome.storage.local.set({ session: s });
  },
  async remove() {
    await chrome.storage.local.remove('session');
  }
};

let current: SessionStore = chromeStore;

export function setSessionStore(s: SessionStore): void {
  current = s;
}

export function sessionStore(): SessionStore {
  return current;
}
