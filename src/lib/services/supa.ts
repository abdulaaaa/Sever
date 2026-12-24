// Supabase access: PostgREST for data, plain fetch for refreshing the session.
import { PostgrestClient } from '@supabase/postgrest-js';
import { refreshRejected } from './session';
import { SUPABASE_URL, SUPABASE_KEY, PHONE_LIMITS, PHONE_LIMIT_PREFIX } from '../utils/config';
import type {
  Session,
  Block,
  Settings,
  SiteUsageRow,
  UsageDayRow,
  FocusDay,
  FocusDayRow,
  ChangeOp,
  PendingChange
} from '../types';

// The database refused a change that loosens Sever outside the unlock window
// (supabase/queue.sql). The page queues it instead.
export class LockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LockedError';
  }
}

function dbError(error: { message: string }): Error {
  return error.message.startsWith('locked')
    ? new LockedError(error.message)
    : new Error(`Database error: ${error.message}`);
}

// Session management (still use chrome.storage for persistence)
async function getSession(): Promise<Session | null> {
  const { session } = (await chrome.storage.local.get('session')) as { session?: Session };
  return session || null;
}

// A client for one operation. Every request carries the user's token, so none can go out as the
// anonymous role, which row-level security answers with no rows and no error (it looks empty).
function clientFor(session: Session): PostgrestClient {
  return new PostgrestClient(`${SUPABASE_URL}/rest/v1`, {
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${session.access_token}` }
  });
}

// Swaps a nearly expired session for a new one and saves it. Returns the session to use.
async function refreshSession(session: Session): Promise<Session> {
  let res: Response;
  try {
    res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: session.refresh_token })
    });
  } catch {
    throw new Error('Could not refresh the session');
  }

  if (res.ok) {
    const data = (await res.json()) as {
      access_token: string;
      refresh_token: string;
      expires_in?: number;
      user: { id: string; email?: string };
    };
    const newSession: Session = {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
      user: { id: data.user.id, email: data.user.email || '' }
    };
    await chrome.storage.local.set({ session: newSession });
    return newSession;
  }
  if (!refreshRejected(res.status)) throw new Error('Could not refresh the session');

  // Another page or the background worker may have refreshed first and saved a newer session.
  const latest = await getSession();
  if (latest && latest.refresh_token !== session.refresh_token) return latest;
  await chrome.storage.local.remove('session');
  throw new Error('Session expired');
}

// Refresh tokens can be used once. The reads in a sync run in parallel, so they share one refresh
// instead of each spending the same token, which would get every call but the first turned down.
const refreshing = new Map<string, Promise<Session>>();

function sharedRefresh(session: Session): Promise<Session> {
  let p = refreshing.get(session.refresh_token);
  if (!p) {
    p = refreshSession(session).finally(() => refreshing.delete(session.refresh_token));
    refreshing.set(session.refresh_token, p);
  }
  return p;
}

// Helper to execute database operations with auth
async function withAuth<T>(fn: (db: PostgrestClient) => Promise<T>): Promise<T> {
  let session = await getSession();
  if (!session) throw new Error('signed-out');

  const now = Math.floor(Date.now() / 1000);
  if (session.expires_at - now < 60) session = await sharedRefresh(session);

  return fn(clientFor(session));
}

// Database operations
export async function fetchBlocks(): Promise<Block[]> {
  return withAuth(async (supabase) => {
    const { data, error } = await supabase
      .from('blocks')
      .select('*')
      .order('created_at', { ascending: true });

    if (error) throw new Error(`Database error: ${error.message}`);
    return data || [];
  });
}

export async function fetchSettings(): Promise<Settings[]> {
  return withAuth(async (supabase) => {
    const { data, error } = await supabase.from('settings').select('*');
    if (error) throw new Error(`Database error: ${error.message}`);
    return data || [];
  });
}

export async function fetchUsage(day: string): Promise<Pick<UsageDayRow, 'seconds'>[]> {
  return withAuth(async (supabase) => {
    const { data, error } = await supabase.from('usage').select('seconds').eq('day', day);

    if (error) throw new Error(`Database error: ${error.message}`);
    return data || [];
  });
}

// Today's seconds in the limited iPhone apps, keyed by site ("instagram.com").
export async function fetchPhoneUsage(day: string): Promise<Record<string, number>> {
  return withAuth(async (supabase) => {
    const keys = Object.keys(PHONE_LIMITS).map((d) => PHONE_LIMIT_PREFIX + d);
    const { data, error } = await supabase
      .from('site_usage')
      .select('site, seconds')
      .eq('day', day)
      .in('site', keys);

    if (error) throw new Error(`Database error: ${error.message}`);
    const out: Record<string, number> = {};
    for (const r of data || []) out[r.site.slice(PHONE_LIMIT_PREFIX.length)] = r.seconds;
    return out;
  });
}

// Seconds so far in the iPhone apps that are open right now, under the same site keys as
// site_usage. Needs the phone_open_seconds function from the README.
export async function fetchOpenPhone(): Promise<SiteUsageRow[]> {
  return withAuth(async (supabase) => {
    const { data, error } = await supabase.rpc('phone_open_seconds');
    if (error) throw new Error(`Database error: ${error.message}`);
    return (data as SiteUsageRow[] | null) || [];
  });
}

export async function insertBlocks(rows: Omit<Block, 'id'>[]): Promise<Block[]> {
  return withAuth(async (supabase) => {
    const { data, error } = await supabase.from('blocks').insert(rows).select();

    if (error) throw new Error(`Database error: ${error.message}`);
    return data || [];
  });
}

export async function insertSettings(rows: Settings[]): Promise<Settings[]> {
  return withAuth(async (supabase) => {
    const { data, error } = await supabase.from('settings').insert(rows).select();

    if (error) throw new Error(`Database error: ${error.message}`);
    return data || [];
  });
}

export async function updateSettings(userId: string, updates: Partial<Settings>): Promise<void> {
  return withAuth(async (supabase) => {
    const { error } = await supabase
      .from('settings')
      .update({ ...updates, updated_at: new Date().toISOString() })
      .eq('user_id', userId);

    if (error) throw dbError(error);
  });
}

export async function insertBlock(row: Partial<Block>): Promise<void> {
  return withAuth(async (supabase) => {
    const { error } = await supabase.from('blocks').insert([row]);
    if (error) throw dbError(error);
  });
}

export async function deleteBlock(id: string): Promise<void> {
  return withAuth(async (supabase) => {
    const { error } = await supabase.from('blocks').delete().eq('id', id);
    if (error) throw dbError(error);
  });
}

export async function updateBlock(id: string, updates: Partial<Block>): Promise<void> {
  return withAuth(async (supabase) => {
    const { error } = await supabase.from('blocks').update(updates).eq('id', id);
    if (error) throw dbError(error);
  });
}

export async function addUsage(day: string, seconds: number): Promise<number> {
  return withAuth(async (supabase) => {
    const { data, error } = await supabase.rpc('add_usage', {
      p_day: day,
      p_seconds: seconds
    });

    if (error) throw new Error(`Database error: ${error.message}`);
    return data;
  });
}

export async function addSiteUsage(day: string, site: string, seconds: number): Promise<void> {
  return withAuth(async (supabase) => {
    const { error } = await supabase.rpc('add_site_usage', {
      p_day: day,
      p_site: site,
      p_seconds: seconds
    });

    if (error) throw new Error(`Database error: ${error.message}`);
  });
}

export async function fetchSiteUsageSince(fromDay: string): Promise<SiteUsageRow[]> {
  return withAuth(async (supabase) => {
    const { data, error } = await supabase
      .from('site_usage')
      .select('day, site, seconds')
      .gte('day', fromDay)
      .order('day', { ascending: false }); // newest first, so a row cap can only drop the oldest days

    if (error) throw new Error(`Database error: ${error.message}`);
    return data || [];
  });
}

export async function fetchUsageSince(fromDay: string): Promise<UsageDayRow[]> {
  return withAuth(async (supabase) => {
    const { data, error } = await supabase
      .from('usage')
      .select('day, seconds')
      .gte('day', fromDay)
      .order('day', { ascending: true });

    if (error) throw new Error(`Database error: ${error.message}`);
    return data || [];
  });
}

// Add to a day's lock-in history.
export async function addFocus(day: string, d: FocusDay): Promise<void> {
  return withAuth(async (supabase) => {
    const { error } = await supabase.rpc('add_focus', {
      p_day: day,
      p_seconds: d.seconds,
      p_sessions: d.sessions,
      p_video: d.video,
      p_done: d.done,
      p_partly: d.partly,
      p_pulled: d.pulled,
      p_early: d.early
    });

    if (error) throw new Error(`Database error: ${error.message}`);
  });
}

export async function fetchFocusSince(fromDay: string): Promise<FocusDayRow[]> {
  return withAuth(async (supabase) => {
    const { data, error } = await supabase
      .from('focus_days')
      .select('day, seconds, sessions, video, done, partly, pulled, early')
      .gte('day', fromDay)
      .order('day', { ascending: false });

    if (error) throw new Error(`Database error: ${error.message}`);
    return data || [];
  });
}

// ---------- the 24-hour queue ----------
// A loosening change made outside the unlock window. The database sets when it applies.
export async function queueChange(change: ChangeOp, label: string): Promise<void> {
  return withAuth(async (supabase) => {
    const { error } = await supabase.from('pending_changes').insert({ change, label });
    if (error) throw dbError(error);
  });
}

export async function fetchPending(): Promise<PendingChange[]> {
  return withAuth(async (supabase) => {
    const { data, error } = await supabase
      .from('pending_changes')
      .select('id, change, label, created_at, apply_after')
      .order('apply_after', { ascending: true });
    if (error) throw dbError(error);
    return data || [];
  });
}

export async function cancelPending(id: string): Promise<void> {
  return withAuth(async (supabase) => {
    const { error } = await supabase.from('pending_changes').delete().eq('id', id);
    if (error) throw dbError(error);
  });
}

// Applies the changes that have waited 24 hours. Returns how many were applied.
export async function applyPending(): Promise<number> {
  return withAuth(async (supabase) => {
    const { data, error } = await supabase.rpc('apply_pending');
    if (error) throw dbError(error);
    return data ?? 0;
  });
}
