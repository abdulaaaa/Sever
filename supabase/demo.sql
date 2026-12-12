-- Demo data and read-only guard for the web dashboard demo account.
-- Run in the Supabase SQL Editor. Safe to run again: it replaces the demo
-- user's usage, site_usage and focus_days rows and touches nobody else's.
-- Create the demo user first in Authentication > Users.

-- The demo account's email lives only here. Change it if you used another email.
CREATE OR REPLACE FUNCTION public.sever_demo_email() RETURNS TEXT
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT 'demo@sever-dashboard.app'::text $$;

-- True when the signed-in user is the demo user.
CREATE OR REPLACE FUNCTION public.sever_is_demo() RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.users u
    WHERE u.id = auth.uid() AND u.email = public.sever_demo_email()
  )
$$;
REVOKE ALL ON FUNCTION public.sever_is_demo() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sever_is_demo() FROM anon;
GRANT EXECUTE ON FUNCTION public.sever_is_demo() TO authenticated;

-- RESTRICTIVE policies only tighten: they are ANDed with the existing ones.
-- Reads are untouched; the demo user cannot insert, update or delete.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['settings', 'blocks', 'usage', 'site_usage', 'focus_days', 'pending_changes'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "Demo user cannot insert" ON public.%I', t);
    EXECUTE format('CREATE POLICY "Demo user cannot insert" ON public.%I AS RESTRICTIVE FOR INSERT WITH CHECK (NOT public.sever_is_demo())', t);
    EXECUTE format('DROP POLICY IF EXISTS "Demo user cannot update" ON public.%I', t);
    EXECUTE format('CREATE POLICY "Demo user cannot update" ON public.%I AS RESTRICTIVE FOR UPDATE USING (NOT public.sever_is_demo()) WITH CHECK (NOT public.sever_is_demo())', t);
    EXECUTE format('DROP POLICY IF EXISTS "Demo user cannot delete" ON public.%I', t);
    EXECUTE format('CREATE POLICY "Demo user cannot delete" ON public.%I AS RESTRICTIVE FOR DELETE USING (NOT public.sever_is_demo())', t);
  END LOOP;
END $$;

-- Seed 84 days ending today. Numbers come from hashtext, so reruns match.
DO $$
DECLARE
  demo_id UUID;
  demo_email TEXT := public.sever_demo_email();
BEGIN
  SELECT id INTO demo_id FROM auth.users WHERE email = demo_email;
  IF demo_id IS NULL THEN
    RAISE EXCEPTION 'demo user % not found: create it in Authentication > Users first', demo_email;
  END IF;

  DELETE FROM public.usage WHERE user_id = demo_id;
  DELETE FROM public.site_usage WHERE user_id = demo_id;
  DELETE FROM public.focus_days WHERE user_id = demo_id;

  -- 4 to 6 sites a day, picked by a day-specific hash order; weekends run heavier.
  INSERT INTO public.site_usage (user_id, day, site, seconds)
  SELECT demo_id, r.day, r.site, r.secs
  FROM (
    SELECT d.day, s.site,
      (300 + abs(hashtext(d.day::text || s.site)) % 2400)
        * CASE WHEN extract(isodow FROM d.day) >= 6 THEN 3 ELSE 2 END / 2 AS secs,
      row_number() OVER (PARTITION BY d.day ORDER BY hashtext(d.day::text || '/' || s.site)) AS rk,
      4 + abs(hashtext('n' || d.day::text)) % 3 AS n
    FROM (SELECT (current_date - g)::date AS day FROM generate_series(0, 83) g) d
    CROSS JOIN (VALUES ('youtube.com'), ('x.com'), ('reddit.com'), ('linkedin.com'),
      ('instagram.com'), ('news.ycombinator.com'), ('phone:instagram.com')) s(site)
  ) r
  WHERE r.rk <= r.n;

  INSERT INTO public.usage (user_id, day, seconds)
  SELECT user_id, day, sum(seconds) FROM public.site_usage
  WHERE user_id = demo_id GROUP BY user_id, day;

  -- Lock-in on about two days in three.
  INSERT INTO public.focus_days (user_id, day, seconds, sessions, video, done, partly, pulled, early)
  SELECT demo_id, f.day, f.sessions * (1200 + f.h % 1800), f.sessions, f.h % 2,
    f.done, f.partly, f.sessions - f.done - f.partly, f.h % 2
  FROM (
    SELECT d.day, abs(hashtext('f' || d.day::text)) AS h,
      1 + abs(hashtext('s' || d.day::text)) % 3 AS sessions,
      (1 + abs(hashtext('s' || d.day::text)) % 3) - ((1 + abs(hashtext('s' || d.day::text)) % 3) / 2) AS done,
      (1 + abs(hashtext('s' || d.day::text)) % 3) / 2 AS partly
    FROM (SELECT (current_date - g)::date AS day FROM generate_series(0, 83) g) d
  ) f
  WHERE f.h % 3 <> 0;
END $$;
