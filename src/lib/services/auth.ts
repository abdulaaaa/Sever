import type { Session } from '../types';
import { SUPABASE_URL, SUPABASE_KEY } from '../utils/config';

// Password sign-in with a plain fetch. Safe on a normal web page (no chrome APIs).
export async function signIn(email: string, password: string): Promise<Session> {
  let res: Response;
  try {
    res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
  } catch {
    throw new Error('Could not reach the server');
  }

  if (res.status === 400) throw new Error('Wrong email or password');
  if (!res.ok) throw new Error('Sign-in failed');

  const data = (await res.json()) as {
    access_token: string;
    refresh_token: string;
    expires_in?: number;
    user: { id: string; email?: string };
  };
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
    user: { id: data.user.id, email: data.user.email || '' }
  };
}
