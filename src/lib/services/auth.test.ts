import { afterEach, describe, expect, it, vi } from 'vitest';
import { signIn } from './auth';

afterEach(() => vi.unstubAllGlobals());

describe('signIn', () => {
  it('posts credentials and returns a session', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        access_token: 'a',
        refresh_token: 'r',
        expires_in: 100,
        user: { id: 'u1', email: 'me@x.com' }
      })
    });
    vi.stubGlobal('fetch', fetchMock);
    const before = Math.floor(Date.now() / 1000);
    const s = await signIn('me@x.com', 'pw');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain('/auth/v1/token?grant_type=password');
    expect(init.method).toBe('POST');
    expect(init.headers.apikey).toBeTruthy();
    expect(JSON.parse(init.body)).toEqual({ email: 'me@x.com', password: 'pw' });
    expect(s.access_token).toBe('a');
    expect(s.refresh_token).toBe('r');
    expect(s.user).toEqual({ id: 'u1', email: 'me@x.com' });
    expect(s.expires_at).toBeGreaterThanOrEqual(before + 100);
  });

  it('defaults expiry to an hour', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ access_token: 'a', refresh_token: 'r', user: { id: 'u' } })
      })
    );
    const before = Math.floor(Date.now() / 1000);
    const s = await signIn('a@b.c', 'pw');
    expect(s.expires_at).toBeGreaterThanOrEqual(before + 3600);
    expect(s.user.email).toBe('');
  });

  it('throws Wrong email or password on 400', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 400, json: async () => ({}) })
    );
    await expect(signIn('a@b.c', 'bad')).rejects.toThrow('Wrong email or password');
  });

  it('throws a different error on network failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    const err = await signIn('a@b.c', 'pw').catch((e: Error) => e);
    expect((err as Error).message).not.toBe('Wrong email or password');
    expect((err as Error).message).toBeTruthy();
  });
});
