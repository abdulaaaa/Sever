// Supabase configuration from environment variables
export const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
export const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_KEY;

// Pages that are always allowed whatever the blocks say. LinkedIn's outbound link pages only
// send you on to another site (a job's Apply button goes through them), and that site is
// still checked against its own blocks.
export const ALWAYS_ALLOWED = ['linkedin.com/safety/go', 'linkedin.com/redir/redirect'];

// The unused part of a site's access window, charged to the daily limit when the window ends
// ("unused:linkedin.com"). It is in the day's limit total but is not time spent, so the
// analytics page takes it out.
export const UNUSED_PREFIX = 'unused:';

// iPhone apps whose time is sent by iOS Shortcuts automations and counts against the daily
// limit, stored under "phone:instagram.com" and added to usage by phone_event. Each allowance
// (minutes) is always held back from website time. Keep these equal to the ScreenZen limits
// by hand.
export const PHONE_LIMIT_PREFIX = 'phone:';
export const PHONE_LIMITS: Record<string, number> = { 'instagram.com': 15, 'linkedin.com': 5 };

// Validate configuration at runtime
if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error('Sever: Missing Supabase configuration. Check your .env file.');
}
