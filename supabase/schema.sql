-- Settings, one row per user
CREATE TABLE IF NOT EXISTS settings (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  daily_limit_minutes INTEGER NOT NULL DEFAULT 80,
  budget_sites TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE settings ADD COLUMN IF NOT EXISTS settings_unlock_schedule JSONB;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS person_terms JSONB NOT NULL DEFAULT '{}';
ALTER TABLE settings ADD COLUMN IF NOT EXISTS focus_config JSONB NOT NULL DEFAULT '{}';
ALTER TABLE settings ADD COLUMN IF NOT EXISTS open_delay_seconds INTEGER;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS access_window_minutes INTEGER;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS yt_minimize_schedule JSONB
  DEFAULT '{"start": "21:00", "end": "12:00", "days": [0, 1, 2, 3, 4, 5, 6]}';

-- Blocking rules
CREATE TABLE IF NOT EXISTS blocks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('page', 'site', 'allow')),
  target TEXT NOT NULL,
  person TEXT,
  schedule JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seconds counted against the daily limit, one row per day
CREATE TABLE IF NOT EXISTS usage (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  seconds INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);

-- Seconds per site per day, for the Analytics page
CREATE TABLE IF NOT EXISTS site_usage (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  site TEXT NOT NULL,
  seconds INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day, site)
);

-- Lock-in history, one row per day
CREATE TABLE IF NOT EXISTS focus_days (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  seconds INTEGER NOT NULL DEFAULT 0,
  sessions INTEGER NOT NULL DEFAULT 0,
  video INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0,
  partly INTEGER NOT NULL DEFAULT 0,
  pulled INTEGER NOT NULL DEFAULT 0,
  early INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);

-- Adds to today's limit time and returns the new total
CREATE OR REPLACE FUNCTION add_usage(p_day DATE, p_seconds INTEGER)
RETURNS INTEGER AS $$
DECLARE
  new_total INTEGER;
BEGIN
  p_seconds := greatest(p_seconds, 0); -- only ever adds: negative time would lift the limit
  INSERT INTO usage (user_id, day, seconds)
  VALUES (auth.uid(), p_day, p_seconds)
  ON CONFLICT (user_id, day)
  DO UPDATE SET seconds = usage.seconds + p_seconds;

  SELECT seconds INTO new_total
  FROM usage
  WHERE user_id = auth.uid() AND day = p_day;

  RETURN new_total;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Adds to one site's time for a day
CREATE OR REPLACE FUNCTION add_site_usage(p_day DATE, p_site TEXT, p_seconds INTEGER)
RETURNS VOID AS $$
BEGIN
  p_seconds := greatest(p_seconds, 0); -- only ever adds
  INSERT INTO site_usage (user_id, day, site, seconds)
  VALUES (auth.uid(), p_day, p_site, p_seconds)
  ON CONFLICT (user_id, day, site)
  DO UPDATE SET seconds = site_usage.seconds + p_seconds;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Adds to a day's lock-in history
CREATE OR REPLACE FUNCTION add_focus(
  p_day DATE, p_seconds INTEGER, p_sessions INTEGER, p_video INTEGER,
  p_done INTEGER, p_partly INTEGER, p_pulled INTEGER, p_early INTEGER
)
RETURNS VOID AS $$
BEGIN
  -- Only ever adds: a negative value counts as zero.
  p_seconds := greatest(p_seconds, 0); p_sessions := greatest(p_sessions, 0);
  p_video := greatest(p_video, 0); p_done := greatest(p_done, 0); p_partly := greatest(p_partly, 0);
  p_pulled := greatest(p_pulled, 0); p_early := greatest(p_early, 0);
  INSERT INTO public.focus_days AS f (user_id, day, seconds, sessions, video, done, partly, pulled, early)
  VALUES (auth.uid(), p_day, p_seconds, p_sessions, p_video, p_done, p_partly, p_pulled, p_early)
  ON CONFLICT (user_id, day)
  DO UPDATE SET
    seconds = f.seconds + p_seconds,
    sessions = f.sessions + p_sessions,
    video = f.video + p_video,
    done = f.done + p_done,
    partly = f.partly + p_partly,
    pulled = f.pulled + p_pulled,
    early = f.early + p_early;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

-- Row Level Security: each user only sees their own rows
ALTER TABLE settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE site_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE focus_days ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can manage their own settings" ON settings;
CREATE POLICY "Users can manage their own settings"
  ON settings FOR ALL USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can manage their own blocks" ON blocks;
CREATE POLICY "Users can manage their own blocks"
  ON blocks FOR ALL USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can manage their own usage" ON usage;
CREATE POLICY "Users can manage their own usage"
  ON usage FOR ALL USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can manage their own site usage" ON site_usage;
CREATE POLICY "Users can manage their own site usage"
  ON site_usage FOR ALL USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can manage their own focus days" ON focus_days;
CREATE POLICY "Users can manage their own focus days"
  ON focus_days FOR ALL USING (auth.uid() = user_id);
