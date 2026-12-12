import { describe, it, expect, vi } from 'vitest';
import type { Session } from '../lib/types';
import type { SessionStore } from '../lib/services/store';
import { restore, login, logout } from './flow';
import { webStore } from './webStore';

const sess: Session = {
  access_token: 'a',
  refresh_token: 'r',
  expires_at: 1,
  user: { id: 'u', email: 'me@x.com' }
};

function fakeStore(initial: Session | null = null): SessionStore & { cur: Session | null } {
  const s = {
    cur: initial,
    async get() {
      return s.cur;
    },
    async set(v: Session) {
      s.cur = v;
    },
    async remove() {
      s.cur = null;
    }
  };
  return s;
}

describe('flow', () => {
  it('restores a stored session, even an expired one', async () => {
    expect(await restore(fakeStore(sess))).toEqual({ status: 'signed-in', email: 'me@x.com' });
  });

  it('is signed out with nothing stored', async () => {
    expect(await restore(fakeStore())).toEqual({ status: 'signed-out' });
  });

  it('sign-in saves the session and signs in', async () => {
    const store = fakeStore();
    const signInFn = vi.fn().mockResolvedValue(sess);
    const st = await login(store, 'me@x.com', 'pw', signInFn);
    expect(signInFn).toHaveBeenCalledWith('me@x.com', 'pw');
    expect(st).toEqual({ status: 'signed-in', email: 'me@x.com' });
    expect(store.cur).toEqual(sess);
  });

  it('failed sign-in stays signed out with the error', async () => {
    const store = fakeStore();
    const st = await login(store, 'a', 'b', async () => {
      throw new Error('Wrong email or password');
    });
    expect(st).toEqual({ status: 'signed-out', error: 'Wrong email or password' });
    expect(store.cur).toBeNull();
  });

  it('sign-out clears the store', async () => {
    const store = fakeStore(sess);
    expect(await logout(store)).toEqual({ status: 'signed-out' });
    expect(store.cur).toBeNull();
  });
});

describe('webStore', () => {
  function fakeStorage(): Storage {
    const m = new Map<string, string>();
    return {
      getItem: (k) => m.get(k) ?? null,
      setItem: (k, v) => void m.set(k, v),
      removeItem: (k) => void m.delete(k)
    } as Storage;
  }

  it('round-trips and removes', async () => {
    const st = webStore(fakeStorage());
    expect(await st.get()).toBeNull();
    await st.set(sess);
    expect(await st.get()).toEqual(sess);
    await st.remove();
    expect(await st.get()).toBeNull();
  });

  it('treats bad JSON as no session', async () => {
    const s = fakeStorage();
    s.setItem('sever-session', '{nope');
    expect(await webStore(s).get()).toBeNull();
  });

  it('treats a stored value without the session fields as no session', async () => {
    const s = fakeStorage();
    for (const v of [
      '{}',
      'null',
      '42',
      '{"access_token":"a","refresh_token":"r","expires_at":1}'
    ]) {
      s.setItem('sever-session', v);
      expect(await webStore(s).get()).toBeNull();
    }
  });
});
