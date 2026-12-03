import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  queueChange,
  fetchPending,
  cancelPending,
  applyPending,
  updateSettings,
  deleteBlock,
  insertBlock,
  updateBlock,
  LockedError
} from './supa';

const TOKEN = 'user-token';
const USER = '00000000-0000-4000-8000-000000000001';

interface Sent {
  method: string;
  path: string;
  query: URLSearchParams;
  auth: string | null;
  body: unknown;
}

let sent: Sent[] = [];
let answer: (req: Sent) => { status: number; body: unknown } = () => ({ status: 200, body: [] });

beforeEach(() => {
  sent = [];
  answer = () => ({ status: 200, body: [] });
  const session = {
    access_token: TOKEN,
    refresh_token: 'r',
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: USER, email: 'a@example.com' }
  };
  vi.stubGlobal('chrome', {
    storage: {
      local: { get: async () => ({ session }), set: async () => {}, remove: async () => {} }
    }
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      const text = await req.text();
      const s: Sent = {
        method: req.method,
        path: url.pathname.replace('/rest/v1/', ''),
        query: url.searchParams,
        auth: req.headers.get('authorization'),
        body: text ? JSON.parse(text) : null
      };
      sent.push(s);
      const { status, body } = answer(s);
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' }
      });
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const LOCKED = { status: 400, body: { code: 'P0001', message: 'locked: queue this change' } };

describe('the queue', () => {
  it('queues a change with its label, as the signed-in user', async () => {
    await queueChange({ op: 'budget_remove', site: 'x.com' }, 'Remove x.com');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      method: 'POST',
      path: 'pending_changes',
      auth: `Bearer ${TOKEN}`,
      body: { change: { op: 'budget_remove', site: 'x.com' }, label: 'Remove x.com' }
    });
  });

  it('reads pending changes, soonest first', async () => {
    const row = {
      id: 'p1',
      change: { op: 'set_limit', minutes: 90 },
      label: 'Raise the daily limit to 90 minutes',
      created_at: '2026-12-02T10:00:00Z',
      apply_after: '2026-12-03T10:00:00Z'
    };
    answer = () => ({ status: 200, body: [row] });
    expect(await fetchPending()).toEqual([row]);
    expect(sent[0].method).toBe('GET');
    expect(sent[0].path).toBe('pending_changes');
    expect(sent[0].query.get('order')).toBe('apply_after.asc');
  });

  it('cancels one pending change by id', async () => {
    await cancelPending('p1');
    expect(sent[0]).toMatchObject({ method: 'DELETE', path: 'pending_changes' });
    expect(sent[0].query.get('id')).toBe('eq.p1');
  });

  it('applies changes that have waited, and says how many', async () => {
    answer = () => ({ status: 200, body: 2 });
    expect(await applyPending()).toBe(2);
    expect(sent[0]).toMatchObject({ method: 'POST', path: 'rpc/apply_pending' });
  });

  it('passes other database errors on as ordinary errors', async () => {
    answer = () => ({ status: 500, body: { message: 'boom' } });
    const err = await queueChange({ op: 'set_limit', minutes: 90 }, 'x').catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(LockedError);
  });
});

describe('a change the database refuses while locked', () => {
  it('comes back as a LockedError from every direct write', async () => {
    answer = () => LOCKED;
    for (const write of [
      () => updateSettings(USER, { daily_limit_minutes: 120 }),
      () => deleteBlock('b1'),
      () => insertBlock({ kind: 'allow', target: 'a.com' }),
      () => updateBlock('b1', { person: null })
    ]) {
      const err = await write().catch((e) => e);
      expect(err).toBeInstanceOf(LockedError);
    }
  });

  it('is not confused with other errors', async () => {
    answer = () => ({ status: 400, body: { code: '23505', message: 'duplicate key' } });
    const err = await deleteBlock('b1').catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(LockedError);
    expect(String(err.message)).toContain('duplicate key');
  });
});
