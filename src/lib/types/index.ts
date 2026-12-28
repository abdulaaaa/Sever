// Schedule for time-based blocks
export interface Schedule {
  start: string; // "HH:MM" format
  end: string; // "HH:MM" format
  days: number[]; // 0=Sun, 1=Mon, 2=Tue, 3=Wed, 4=Thu, 5=Fri, 6=Sat
}

// Block kinds
type BlockKind = 'page' | 'site' | 'allow';

// A block rule
export interface Block {
  id: string;
  kind: BlockKind;
  target: string;
  person: string | null;
  schedule: Schedule | null;
  created_at?: string;
}

// User settings
export interface Settings {
  daily_limit_minutes: number;
  budget_sites: string[];
  settings_unlock_schedule?: Schedule | null; // When settings CAN be changed (null = always unlocked)
  person_terms?: Record<string, string[]>; // Extra names/usernames to watch for, by person
  focus_config?: Partial<FocusConfig>; // Lock-in mode settings
  open_delay_seconds?: number; // wait before a daily-limit site opens (unset = 30, 0 = no wait)
  yt_minimize_schedule?: Schedule | null; // when YouTube is cut down as in lock-in mode (null = never)
  access_window_minutes?: number; // how long a daily-limit site stays open after Open (unset = 5)
  time_zone?: string | null; // the browser's time zone, so the database knows the unlock window's local time
}

// A small, explicit change to settings or blocks. These are what the 24-hour queue holds, and
// the SQL in supabase/queue.sql parses the same JSON, so the names and fields must not drift.
export type ChangeOp =
  | { op: 'set_limit'; minutes: number }
  | { op: 'set_delay'; seconds: number }
  | { op: 'set_window'; minutes: number }
  | { op: 'budget_remove'; site: string }
  | { op: 'term_remove'; person: string; term: string }
  | { op: 'focus_site_remove'; site: string }
  | { op: 'unlock_schedule'; schedule: Schedule | null }
  | { op: 'yt_schedule'; schedule: Schedule | null }
  | { op: 'time_zone'; tz: string | null }
  | { op: 'blocks_delete'; ids: string[] }
  | { op: 'allow_add'; target: string }
  | { op: 'block_update'; id: string; updates: Partial<Omit<Block, 'id'>> };

// A loosening change waiting out its 24 hours
export interface PendingChange {
  id: string;
  change: ChangeOp;
  label: string;
  created_at: string;
  apply_after: string;
}

// Supabase session
export interface Session {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  user: {
    id: string;
    email: string;
  };
}

// Cache stored in chrome.storage.local
export interface Cache {
  blocks: Block[];
  settings: Settings;
  usage: {
    day: string;
    seconds: number;
    // Today's seconds per limited iPhone app, e.g. { 'instagram.com': 600 }. Already in seconds.
    phone?: Record<string, number>;
  };
}

// Extension state loaded from storage
export interface ExtensionState {
  blocks: Block[];
  settings: Settings;
  used: number; // website time plus the phone time held back
  limit: number;
  out: boolean;
  web: number; // website seconds today
  phone: number; // seconds actually used in the limited iPhone apps today
  held: number; // seconds held back for those apps
  reserved?: number; // seconds held back for running access windows (already in used)
  windows?: Windows; // running access windows, by site
  session: Session | null;
  lastError: string | null;
  syncedAt: number | null;
  usingDefaults: boolean;
  focus: FocusState | null;
  focusConfig: FocusConfig;
}

// A lock-in session. The running session lives in chrome.storage.local on this
// device; its settings and history are synced.
export interface FocusState {
  task: string;
  totalMs: number; // planned length
  phase: 'focus' | 'paused' | 'break';
  endsAt: number; // when the focus or break ends (ms); not used while paused
  remainingMs?: number; // time left, while paused
  pausedAt?: number;
  sites?: string[]; // what was blocked when the session started; later removals don't unblock
}

// A finished session still waiting for its "how did it go?" answer
export interface FocusUnrated {
  task: string;
  day: string;
}

export interface FocusConfig {
  minutes: number; // default session length
  breakMinutes: number;
  video: string; // YouTube link played during a session, or ""
  sites: string[]; // blocked during a session, on top of the daily-limit sites
}

// One day of lock-in history
export interface FocusDay {
  seconds: number; // time locked in
  sessions: number;
  video: number; // seconds on YouTube while locked in
  done: number;
  partly: number;
  pulled: number;
  early: number; // sessions ended before the timer
}

export interface FocusLog {
  [day: string]: FocusDay;
}

// One row of lock-in history from the database
export interface FocusDayRow extends FocusDay {
  day: string;
}

// Pending usage to sync with server
export interface PendingUsage {
  [day: string]: number; // day key -> seconds
}

// Pending per-site usage to sync with server
export interface PendingSiteUsage {
  [day: string]: { [site: string]: number }; // day key -> site -> seconds
}

// One row of per-site usage from the database
export interface SiteUsageRow {
  day: string;
  site: string;
  seconds: number;
}

// One row of total usage from the database
export interface UsageDayRow {
  day: string;
  seconds: number;
}

// Decision result from decide() function
export interface DecisionResult {
  id?: string;
  budget?: boolean;
  watch?: boolean; // a search or lookalike profile for a blocked person
  focus?: boolean; // blocked for the length of a lock-in session
  strict?: boolean; // on the built-in blocklist
  yt?: boolean; // a YouTube feed or Shorts page while YouTube is minimized
}

// Tracking state stored in session storage
export interface TrackingState {
  since: number; // timestamp
  site?: string; // budget site being counted
  focusVideo?: boolean; // YouTube during a lock-in session: logged, not counted against the limit
  window?: boolean; // the site has a running access window: its time is already held in used
}

// A daily-limit site unlocked after its open wait. The whole window comes off the daily limit
// when it opens; `used` is the part actually spent on the site, which is counted as usual.
export interface AccessWindow {
  day: string; // the day it opened, which it is charged to (it never runs past midnight)
  start: number; // ms
  end: number; // ms
  secs: number; // length in seconds, fixed when it opens
  used: number; // seconds spent on the site in it so far
}

// Keyed by budget site. Kept in chrome.storage.local, so a window outlives the browser.
export type Windows = Record<string, AccessWindow>;

// The worker's answer to the open-wait cover on a daily-limit page
export interface GateReply {
  gated: boolean; // show the cover
  delay?: number; // the open wait in seconds
  waitMs?: number | null; // time left on a wait already running
  endsAt?: number; // when the site's window ends (ms), while it is open
  windowMinutes?: number; // the window length Open gives, for the cover's text
}

// Warning state for notifications
export interface WarnedState {
  day: string;
  list: number[];
}
