-- Tests for schema.sql. Run by scripts/test-sql.sh on a throwaway cluster.
-- Every check RAISEs on failure, and psql stops at the first one.

INSERT INTO auth.users (id) VALUES ('00000000-0000-0000-0000-0000000000b2');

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
