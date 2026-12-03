// Supabase configuration from environment variables
export const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
export const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_KEY;

// Pages that are always allowed whatever the blocks say. LinkedIn's outbound link pages only
// send you on to another site (a job's Apply button goes through them), and that site is
// still checked against its own blocks.
export const ALWAYS_ALLOWED = ['linkedin.com/safety/go', 'linkedin.com/redir/redirect'];

// Sites whose time is recorded for the analytics page but never counted against the daily limit
export const EXTRA_SITES = ['youtube.com', 'whatsapp.com'];
// That time is stored under its own site key ("extra:youtube.com"), so it stays apart from
// limit time even if one of these is later added to or removed from the daily-limit sites.
export const EXTRA_PREFIX = 'extra:';

// The unused part of a site's access window, charged to the daily limit when the window ends
// ("unused:linkedin.com"). It is in the day's limit total but is not time spent, so the
// analytics page takes it out.
export const UNUSED_PREFIX = 'unused:';

// iPhone apps whose time is sent by iOS Shortcuts automations and added to site_usage by the
// phone_event database function (see README). The browser never matches URLs against these;
// the keys ("extra:phone:youtube.com") only tell the analytics page what to show.
export const PHONE_SITES = ['youtube.com', 'whatsapp.com'];
export const PHONE_PREFIX = EXTRA_PREFIX + 'phone:';

// iPhone apps whose time counts against the daily limit, stored under "phone:instagram.com" and
// also added to usage by phone_event. Each allowance (minutes) is always held back from website
// time. Keep these equal to the ScreenZen limits by hand.
export const PHONE_LIMIT_PREFIX = 'phone:';
export const PHONE_LIMITS: Record<string, number> = { 'instagram.com': 15, 'linkedin.com': 5 };

// Validate configuration at runtime
if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error('Sever: Missing Supabase configuration. Check your .env file.');
}
