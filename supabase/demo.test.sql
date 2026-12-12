-- Tests for demo.sql. Run by scripts/test-sql.sh from the repo root, after a
-- check that the seed raises while the demo user is missing.
-- Every check RAISEs on failure, and psql stops at the first one.

INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-0000-0000-0000000000d1', 'demo@sever-dashboard.app'),
  ('00000000-0000-0000-0000-0000000000b2', 'other@example.com');

-- The other user's rows, which the seed must leave alone.
INSERT INTO public.usage (user_id, day, seconds) VALUES ('00000000-0000-0000-0000-0000000000b2', current_date, 777);
INSERT INTO public.site_usage (user_id, day, site, seconds) VALUES ('00000000-0000-0000-0000-0000000000b2', current_date, 'a.com', 777);
INSERT INTO public.focus_days (user_id, day, seconds, sessions) VALUES ('00000000-0000-0000-0000-0000000000b2', current_date, 60, 1);

\i supabase/demo.sql
CREATE TEMP TABLE first_run AS
  SELECT day, site, seconds FROM public.site_usage WHERE user_id = '00000000-0000-0000-0000-0000000000d1';
\i supabase/demo.sql

DO $$
DECLARE
  d UUID := '00000000-0000-0000-0000-0000000000d1';
  o UUID := '00000000-0000-0000-0000-0000000000b2';
  n INTEGER;
BEGIN
  SELECT count(*) INTO n FROM public.usage WHERE user_id = d;
  IF n <> 84 THEN RAISE EXCEPTION 'FAIL: expected 84 usage days, got %', n; END IF;
  SELECT count(DISTINCT day) INTO n FROM public.usage WHERE user_id = d AND day > current_date - 84 AND day <= current_date;
  IF n <> 84 THEN RAISE EXCEPTION 'FAIL: usage days not the last 84'; END IF;

  SELECT count(*) INTO n FROM public.usage u WHERE u.user_id = d
    AND u.seconds IS DISTINCT FROM (SELECT sum(s.seconds) FROM public.site_usage s WHERE s.user_id = d AND s.day = u.day);
  IF n <> 0 THEN RAISE EXCEPTION 'FAIL: % days where usage differs from site_usage sum', n; END IF;

  SELECT count(*) INTO n FROM (SELECT day FROM public.site_usage WHERE user_id = d GROUP BY day HAVING count(*) NOT BETWEEN 4 AND 6) x;
  IF n <> 0 THEN RAISE EXCEPTION 'FAIL: % days without 4 to 6 sites', n; END IF;
  SELECT count(*) INTO n FROM public.site_usage WHERE user_id = d AND site = 'phone:instagram.com';
  IF n = 0 THEN RAISE EXCEPTION 'FAIL: no phone site rows'; END IF;

  SELECT count(*) INTO n FROM public.focus_days WHERE user_id = d;
  IF n < 30 OR n > 70 THEN RAISE EXCEPTION 'FAIL: unexpected focus_days count %', n; END IF;
  SELECT count(*) INTO n FROM public.focus_days WHERE user_id = d AND (done + partly + pulled <> sessions OR seconds <= 0);
  IF n <> 0 THEN RAISE EXCEPTION 'FAIL: % inconsistent focus_days rows', n; END IF;

  -- Running twice gives the same data as running once.
  SELECT count(*) INTO n FROM (
    (SELECT day, site, seconds FROM first_run EXCEPT SELECT day, site, seconds FROM public.site_usage WHERE user_id = d)
    UNION ALL
    (SELECT day, site, seconds FROM public.site_usage WHERE user_id = d EXCEPT SELECT day, site, seconds FROM first_run)) x;
  IF n <> 0 THEN RAISE EXCEPTION 'FAIL: rerun changed the data'; END IF;

  -- The other user is untouched.
  IF (SELECT seconds FROM public.usage WHERE user_id = o) <> 777 OR (SELECT count(*) FROM public.usage WHERE user_id = o) <> 1
     OR (SELECT count(*) FROM public.site_usage WHERE user_id = o) <> 1
     OR (SELECT count(*) FROM public.focus_days WHERE user_id = o) <> 1
  THEN RAISE EXCEPTION 'FAIL: other user rows changed'; END IF;
END $$;

-- As the demo user: reads work, writes are refused.
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000d1', false);
DO $$
DECLARE
  d UUID := '00000000-0000-0000-0000-0000000000d1';
  q TEXT;
  n INTEGER;
BEGIN
  IF NOT public.sever_is_demo() THEN RAISE EXCEPTION 'FAIL: sever_is_demo should be true'; END IF;
  SELECT count(*) INTO n FROM public.usage;
  IF n <> 84 THEN RAISE EXCEPTION 'FAIL: demo user should read its 84 rows, got %', n; END IF;
  FOREACH q IN ARRAY ARRAY[
    format('INSERT INTO public.usage (user_id, day, seconds) VALUES (%L, current_date + 5, 1)', d),
    format('INSERT INTO public.site_usage (user_id, day, site, seconds) VALUES (%L, current_date + 5, ''z.com'', 1)', d),
    format('INSERT INTO public.focus_days (user_id, day) VALUES (%L, current_date + 5)', d),
    format('INSERT INTO public.blocks (user_id, kind, target) VALUES (%L, ''site'', ''z.com'')', d),
    format('INSERT INTO public.settings (user_id) VALUES (%L)', d),
    format('INSERT INTO public.pending_changes (user_id, change) VALUES (%L, ''{}'')', d)
  ] LOOP
    BEGIN
      EXECUTE q;
      RAISE EXCEPTION 'FAIL: demo insert allowed: %', q;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  -- Updates and deletes match no rows under RLS, so the data must not change.
  UPDATE public.usage SET seconds = 1;
  DELETE FROM public.usage;
  DELETE FROM public.site_usage;
  DELETE FROM public.focus_days;
  UPDATE public.focus_days SET seconds = 1;
END $$;
RESET ROLE;

DO $$
DECLARE d UUID := '00000000-0000-0000-0000-0000000000d1';
BEGIN
  IF (SELECT count(*) FROM public.usage WHERE user_id = d) <> 84
     OR (SELECT count(*) FROM public.usage WHERE user_id = d AND seconds = 1) <> 0
     OR (SELECT count(*) FROM public.site_usage WHERE user_id = d) = 0
     OR (SELECT count(*) FROM public.focus_days WHERE user_id = d AND seconds = 1) <> 0
  THEN RAISE EXCEPTION 'FAIL: demo user write got through'; END IF;
END $$;

-- As another user: writes still work.
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b2', false);
DO $$
DECLARE o UUID := '00000000-0000-0000-0000-0000000000b2';
BEGIN
  IF public.sever_is_demo() THEN RAISE EXCEPTION 'FAIL: other user is not demo'; END IF;
  INSERT INTO public.usage (user_id, day, seconds) VALUES (o, current_date - 1, 5);
  UPDATE public.usage SET seconds = 6 WHERE user_id = o AND day = current_date - 1;
  IF (SELECT seconds FROM public.usage WHERE user_id = o AND day = current_date - 1) <> 6 THEN
    RAISE EXCEPTION 'FAIL: other user update did not apply';
  END IF;
  DELETE FROM public.usage WHERE user_id = o AND day = current_date - 1;
  IF EXISTS (SELECT 1 FROM public.usage WHERE user_id = o AND day = current_date - 1) THEN
    RAISE EXCEPTION 'FAIL: other user delete did not apply';
  END IF;
END $$;
RESET ROLE;

-- The add RPCs only ever add: negative seconds count as zero, for any user.
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b2', false);
DO $$
DECLARE o UUID := '00000000-0000-0000-0000-0000000000b2';
BEGIN
  PERFORM public.add_usage(current_date - 2, 100);
  IF public.add_usage(current_date - 2, -50) <> 100 THEN
    RAISE EXCEPTION 'FAIL: add_usage took negative seconds';
  END IF;
  PERFORM public.add_site_usage(current_date - 2, 'a.com', 100);
  PERFORM public.add_site_usage(current_date - 2, 'a.com', -50);
  IF (SELECT seconds FROM public.site_usage WHERE user_id = o AND day = current_date - 2 AND site = 'a.com') <> 100 THEN
    RAISE EXCEPTION 'FAIL: add_site_usage took negative seconds';
  END IF;
  PERFORM public.add_focus(current_date - 2, 100, 2, 0, 1, 0, 0, 0);
  PERFORM public.add_focus(current_date - 2, -50, -1, -1, -1, -1, -1, -1);
  IF (SELECT seconds FROM public.focus_days WHERE user_id = o AND day = current_date - 2) <> 100
     OR (SELECT sessions FROM public.focus_days WHERE user_id = o AND day = current_date - 2) <> 2
     OR (SELECT done FROM public.focus_days WHERE user_id = o AND day = current_date - 2) <> 1 THEN
    RAISE EXCEPTION 'FAIL: add_focus took negative values';
  END IF;
END $$;
RESET ROLE;
SELECT 'demo tests passed';
