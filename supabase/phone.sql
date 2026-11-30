-- Secrets the phone may use. Only a hash is stored. RLS is on with no
-- policies, so only the phone_event function can read these tables.
CREATE TABLE IF NOT EXISTS phone_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE
);

-- Apps that are open on the phone right now, waiting for their close event
CREATE TABLE IF NOT EXISTS phone_open (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  app TEXT NOT NULL,
  opened_at TIMESTAMPTZ NOT NULL,
  day DATE NOT NULL,
  PRIMARY KEY (user_id, app)
);

ALTER TABLE phone_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE phone_open ENABLE ROW LEVEL SECURITY;

-- Called by the iPhone when an app is opened or closed. A close is paired with
-- the open before it and the seconds between them are added to site_usage.
-- Instagram and LinkedIn are stored under "phone:<site>" and also added to the
-- usage table, so they count against the daily limit. YouTube and WhatsApp are
-- stored under "extra:phone:<site>" and never touch usage, so they are tracked
-- only. Returns the seconds added.
CREATE OR REPLACE FUNCTION phone_event(p_secret TEXT, p_app TEXT, p_event TEXT, p_time TEXT)
RETURNS INTEGER AS $$
DECLARE
  v_cap CONSTANT INTEGER := 7200; -- most seconds one session can add, in case a close was missed
  v_user UUID;
  v_app TEXT := lower(p_app);
  v_site TEXT;
  v_at TIMESTAMPTZ := p_time::timestamptz;
  v_open public.phone_open%ROWTYPE;
  v_secs INTEGER;
BEGIN
  SELECT user_id INTO v_user FROM public.phone_tokens
  WHERE token_hash = encode(sha256(convert_to(p_secret, 'UTF8')), 'hex');
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'unknown secret';
  END IF;

  v_site := CASE v_app
    WHEN 'instagram' THEN 'phone:instagram.com'
    WHEN 'linkedin' THEN 'phone:linkedin.com'
    WHEN 'youtube' THEN 'extra:phone:youtube.com'
    WHEN 'whatsapp' THEN 'extra:phone:whatsapp.com'
  END;
  IF v_site IS NULL THEN
    RAISE EXCEPTION 'unknown app';
  END IF;

  IF p_event = 'open' THEN
    -- p_time is the phone's local time, so its first ten characters are the local day.
    -- An open that never got its close is replaced and counts as nothing.
    INSERT INTO public.phone_open (user_id, app, opened_at, day)
    VALUES (v_user, v_app, v_at, left(p_time, 10)::date)
    ON CONFLICT (user_id, app)
    DO UPDATE SET opened_at = EXCLUDED.opened_at, day = EXCLUDED.day;
    RETURN 0;
  ELSIF p_event = 'close' THEN
    DELETE FROM public.phone_open
    WHERE user_id = v_user AND app = v_app
    RETURNING * INTO v_open;
    IF NOT FOUND THEN
      RETURN 0;
    END IF;
    v_secs := least(floor(extract(epoch FROM v_at - v_open.opened_at)), v_cap)::integer;
    IF v_secs < 1 THEN
      RETURN 0;
    END IF;
    INSERT INTO public.site_usage AS s (user_id, day, site, seconds)
    VALUES (v_user, v_open.day, v_site, v_secs)
    ON CONFLICT (user_id, day, site)
    DO UPDATE SET seconds = s.seconds + v_secs;
    IF v_site LIKE 'phone:%' THEN
      INSERT INTO public.usage AS u (user_id, day, seconds)
      VALUES (v_user, v_open.day, v_secs)
      ON CONFLICT (user_id, day)
      DO UPDATE SET seconds = u.seconds + v_secs;
    END IF;
    RETURN v_secs;
  END IF;
  RAISE EXCEPTION 'unknown event';
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

GRANT EXECUTE ON FUNCTION phone_event(TEXT, TEXT, TEXT, TEXT) TO anon;

-- Called by the extension to count apps that are open on the phone right now,
-- before their close arrives. Returns each one's seconds so far under the same
-- site keys phone_event uses, capped at 2 hours like a finished session.
CREATE OR REPLACE FUNCTION phone_open_seconds()
RETURNS TABLE (day DATE, site TEXT, seconds INTEGER) AS $$
  SELECT o.day,
    CASE o.app
      WHEN 'instagram' THEN 'phone:instagram.com'
      WHEN 'linkedin' THEN 'phone:linkedin.com'
      WHEN 'youtube' THEN 'extra:phone:youtube.com'
      WHEN 'whatsapp' THEN 'extra:phone:whatsapp.com'
    END,
    least(greatest(floor(extract(epoch FROM now() - o.opened_at)), 0), 7200)::integer
  FROM public.phone_open o
  WHERE o.user_id = auth.uid();
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '';

REVOKE EXECUTE ON FUNCTION phone_open_seconds() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION phone_open_seconds() TO authenticated;
