import type { Session } from '../lib/types';
import type { SessionStore } from '../lib/services/store';

export interface AuthState {
  status: 'signed-in' | 'signed-out';
  email?: string;
  error?: string;
}

// An expired session still restores: the data layer refreshes it.
export async function restore(store: SessionStore): Promise<AuthState> {
  const s = await store.get();
  return s ? { status: 'signed-in', email: s.user.email } : { status: 'signed-out' };
}

export async function login(
  store: SessionStore,
  email: string,
  password: string,
  signInFn: (email: string, password: string) => Promise<Session>
): Promise<AuthState> {
  try {
    const s = await signInFn(email, password);
    await store.set(s);
    return { status: 'signed-in', email: s.user.email };
  } catch (e) {
    return { status: 'signed-out', error: e instanceof Error ? e.message : 'Sign-in failed' };
  }
}

export async function logout(store: SessionStore): Promise<AuthState> {
  await store.remove();
  return { status: 'signed-out' };
}
