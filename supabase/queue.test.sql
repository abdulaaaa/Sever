-- Tests for queue.sql. Run by scripts/test-sql.sh on a throwaway cluster.
-- Every check RAISEs on failure, and psql stops at the first one.

CREATE SCHEMA t;
GRANT USAGE ON SCHEMA t TO authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA t GRANT EXECUTE ON FUNCTIONS TO authenticated;

-- A schedule in UTC, from a number of hours before/after now (all days).
CREATE FUNCTION t.win(p_from INTEGER, p_to INTEGER) RETURNS JSONB LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'start', to_char((now() AT TIME ZONE 'UTC') + make_interval(hours => p_from), 'HH24:MI'),
    'end', to_char((now() AT TIME ZONE 'UTC') + make_interval(hours => p_to), 'HH24:MI'),
    'days', '[]'::jsonb)
$$;

-- A fresh user with settings, blocks and a lock (or none when p_sched is null).
CREATE FUNCTION t.mk(p_sched JSONB, p_tz TEXT) RETURNS UUID LANGUAGE plpgsql AS $$
DECLARE u UUID := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id) VALUES (u);
  INSERT INTO public.settings (user_id, daily_limit_minutes, budget_sites, person_terms, focus_config)
  VALUES (u, 80, ARRAY['a.com', 'b.com'], '{"Jane": ["jd", "jane"]}', '{"sites": ["x.com", "y.com"]}');
  INSERT INTO public.blocks (user_id, kind, target, person) VALUES
    (u, 'site', 'one.com', NULL), (u, 'page', 'two.com/p', 'Jane'), (u, 'allow', 'ok.com', NULL);
  UPDATE public.settings SET settings_unlock_schedule = p_sched, time_zone = p_tz WHERE user_id = u;
  RETURN u;
END $$;

CREATE FUNCTION t.locked(q TEXT, u UUID) RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE ok BOOLEAN := FALSE; sql TEXT := replace(q, '{u}', quote_literal(u));
BEGIN
  BEGIN
    EXECUTE sql;
  EXCEPTION WHEN raise_exception THEN
    IF sqlerrm LIKE 'locked: queue this change%' THEN ok := TRUE; END IF;
  END;
  IF NOT ok THEN RAISE EXCEPTION 'FAIL: expected locked: %', q; END IF;
END $$;

CREATE FUNCTION t.ok(q TEXT, u UUID) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE replace(q, '{u}', quote_literal(u));
END $$;

CREATE FUNCTION t.eq(a ANYELEMENT, b ANYELEMENT, msg TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  IF a IS DISTINCT FROM b THEN RAISE EXCEPTION 'FAIL: % (got %, wanted %)', msg, a, b; END IF;
END $$;

-- Queue a change for a user (the insert trigger takes the user from the claim).
CREATE FUNCTION t.queue(u UUID, c TEXT, l TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', u::text, true);
  INSERT INTO public.pending_changes (user_id, change, label) VALUES (u, c::jsonb, l);
END $$;

CREATE FUNCTION t.as_user(u UUID) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', u::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $$;

-- 1. Outside the window: loosening settings changes are refused
DO $$
DECLARE u UUID := t.mk(t.win(2, 3), 'UTC');
BEGIN
  PERFORM t.locked('UPDATE public.settings SET daily_limit_minutes = 81 WHERE user_id = {u}', u);
  -- Deleting the row would bring back the defaults, which have no lock.
  PERFORM t.locked('DELETE FROM public.settings WHERE user_id = {u}', u);
  PERFORM t.locked('UPDATE public.settings SET open_delay_seconds = 10 WHERE user_id = {u}', u);
  PERFORM t.locked('UPDATE public.settings SET access_window_minutes = 6 WHERE user_id = {u}', u);
  PERFORM t.locked('UPDATE public.settings SET budget_sites = ARRAY[''a.com''] WHERE user_id = {u}', u);
  PERFORM t.locked('UPDATE public.settings SET budget_sites = ARRAY[]::text[] WHERE user_id = {u}', u);
  PERFORM t.locked('UPDATE public.settings SET person_terms = ''{"Jane": ["jd"]}'' WHERE user_id = {u}', u);
  PERFORM t.locked('UPDATE public.settings SET person_terms = ''{}'' WHERE user_id = {u}', u);
  PERFORM t.locked('UPDATE public.settings SET focus_config = ''{"sites": ["x.com"]}'' WHERE user_id = {u}', u);
  PERFORM t.locked('UPDATE public.settings SET focus_config = ''{}'' WHERE user_id = {u}', u);
  PERFORM t.locked('UPDATE public.settings SET settings_unlock_schedule = NULL WHERE user_id = {u}', u);
  PERFORM t.locked('UPDATE public.settings SET settings_unlock_schedule = ''{"start":"01:00","end":"02:00","days":[]}'' WHERE user_id = {u}', u);
  PERFORM t.locked('UPDATE public.settings SET yt_minimize_schedule = NULL WHERE user_id = {u}', u);
  PERFORM t.locked('UPDATE public.settings SET yt_minimize_schedule = ''{"start":"01:00","end":"02:00"}'' WHERE user_id = {u}', u);
  PERFORM t.locked('UPDATE public.settings SET time_zone = ''Asia/Tokyo'' WHERE user_id = {u}', u);
  PERFORM t.locked('UPDATE public.settings SET time_zone = NULL WHERE user_id = {u}', u);

  -- Tightening, neutral and no-op changes go straight through
  PERFORM t.ok('UPDATE public.settings SET daily_limit_minutes = 70 WHERE user_id = {u}', u);
  PERFORM t.ok('UPDATE public.settings SET daily_limit_minutes = 70 WHERE user_id = {u}', u);
  PERFORM t.ok('UPDATE public.settings SET open_delay_seconds = 60 WHERE user_id = {u}', u);
  PERFORM t.ok('UPDATE public.settings SET access_window_minutes = 2 WHERE user_id = {u}', u);
  PERFORM t.ok('UPDATE public.settings SET budget_sites = ARRAY[''a.com'', ''b.com'', ''c.com''] WHERE user_id = {u}', u);
  PERFORM t.ok('UPDATE public.settings SET person_terms = ''{"Jane": ["jd", "jane", "j"], "Bob": ["b"]}'' WHERE user_id = {u}', u);
  PERFORM t.ok('UPDATE public.settings SET focus_config = ''{"sites": ["x.com", "y.com", "z.com"], "other": 1}'' WHERE user_id = {u}', u);
  PERFORM t.ok('UPDATE public.settings SET updated_at = now() WHERE user_id = {u}', u);
  PERFORM t.eq((SELECT daily_limit_minutes FROM public.settings WHERE user_id = u), 70, 'limit lowered');
END $$;

-- 2. Outside the window: blocks
DO $$
DECLARE
  u UUID := t.mk(t.win(2, 3), 'UTC');
  v_site UUID; v_page UUID; v_allow UUID;
BEGIN
  SELECT id INTO v_site FROM public.blocks WHERE user_id = u AND kind = 'site';
  SELECT id INTO v_page FROM public.blocks WHERE user_id = u AND kind = 'page';
  SELECT id INTO v_allow FROM public.blocks WHERE user_id = u AND kind = 'allow';
  PERFORM t.locked(format('DELETE FROM public.blocks WHERE id = %L', v_site), u);
  PERFORM t.locked(format('DELETE FROM public.blocks WHERE id = %L', v_page), u);
  PERFORM t.locked('INSERT INTO public.blocks (user_id, kind, target) VALUES ({u}, ''allow'', ''new.com'')', u);
  PERFORM t.locked(format('UPDATE public.blocks SET target = ''other.com'' WHERE id = %L', v_site), u);
  PERFORM t.locked(format('UPDATE public.blocks SET kind = ''allow'' WHERE id = %L', v_site), u);
  PERFORM t.locked(format('UPDATE public.blocks SET schedule = ''{"start":"01:00","end":"02:00"}'' WHERE id = %L', v_site), u);
  -- Clearing or renaming a person stops their name being matched
  PERFORM t.locked(format('UPDATE public.blocks SET person = NULL WHERE id = %L', v_page), u);
  PERFORM t.locked(format('UPDATE public.blocks SET person = '''' WHERE id = %L', v_page), u);
  PERFORM t.locked(format('UPDATE public.blocks SET person = ''Janet'' WHERE id = %L', v_page), u);
  -- Naming a block that had none is fine, but not together with another change
  PERFORM t.locked(format('UPDATE public.blocks SET person = ''Sam'', target = ''x.com'' WHERE id = %L', v_site), u);
  PERFORM t.ok(format('UPDATE public.blocks SET person = ''Sam'' WHERE id = %L', v_site), u);
  PERFORM t.eq((SELECT person FROM public.blocks WHERE id = v_site), 'Sam', 'person named');
  -- Tightening: add blocks, remove allow rules
  PERFORM t.ok('INSERT INTO public.blocks (user_id, kind, target) VALUES ({u}, ''site'', ''new.com'')', u);
  PERFORM t.ok('INSERT INTO public.blocks (user_id, kind, target) VALUES ({u}, ''page'', ''new.com/p'')', u);
  PERFORM t.ok(format('DELETE FROM public.blocks WHERE id = %L', v_allow), u);
END $$;

-- 3. Inside the window, with no schedule, and with an empty schedule
DO $$
DECLARE
  u UUID := t.mk(t.win(-1, 1), 'UTC');
  n UUID := t.mk(NULL, NULL);
  v UUID;
BEGIN
  FOREACH v IN ARRAY ARRAY[u, n] LOOP
    PERFORM t.ok('UPDATE public.settings SET daily_limit_minutes = 500, open_delay_seconds = 0, access_window_minutes = 60,
      budget_sites = ''{}'', person_terms = ''{}'', focus_config = ''{}'', yt_minimize_schedule = NULL WHERE user_id = {u}', v);
    PERFORM t.ok('INSERT INTO public.blocks (user_id, kind, target) VALUES ({u}, ''allow'', ''new.com'')', v);
    PERFORM t.ok('DELETE FROM public.blocks WHERE user_id = {u} AND kind <> ''allow''', v);
  END LOOP;
  PERFORM t.ok('UPDATE public.settings SET settings_unlock_schedule = NULL WHERE user_id = {u}', u);
  PERFORM t.ok('UPDATE public.settings SET time_zone = ''Asia/Tokyo'' WHERE user_id = {u}', u);
  -- A lock with no time zone counts as locked
  v := t.mk(t.win(-1, 1), NULL);
  PERFORM t.locked('UPDATE public.settings SET daily_limit_minutes = 500 WHERE user_id = {u}', v);
  -- and its zone can't be filled in at once, or a zone whose window is open now would unlock it
  PERFORM t.locked('UPDATE public.settings SET time_zone = ''UTC'' WHERE user_id = {u}', v);
  -- A lock schedule missing its times counts as locked, not open
  v := t.mk('{"days":[0,1,2,3,4,5,6]}'::jsonb, 'UTC');
  PERFORM t.locked('UPDATE public.settings SET daily_limit_minutes = 500 WHERE user_id = {u}', v);
  v := t.mk('{"start":"00:00"}'::jsonb, 'UTC');
  PERFORM t.locked('UPDATE public.settings SET daily_limit_minutes = 500 WHERE user_id = {u}', v);
  -- With no lock, the zone can be set straight away
  n := t.mk(NULL, NULL);
  PERFORM t.ok('UPDATE public.settings SET time_zone = ''UTC'' WHERE user_id = {u}', n);
  -- Turning the lock on is not loosening
  n := t.mk(NULL, 'UTC');
  PERFORM t.ok(format('UPDATE public.settings SET settings_unlock_schedule = %L WHERE user_id = {u}', t.win(2, 3)), n);
  PERFORM t.locked('UPDATE public.settings SET daily_limit_minutes = 500 WHERE user_id = {u}', n);
END $$;

-- 4. The overnight window matches schedActive in the stored time zone
DO $$
DECLARE
  s JSONB := '{"start":"21:00","end":"02:00","days":[1]}';
  ny TEXT := 'America/New_York';
BEGIN
  -- 2026-01-05 is a Monday; New York is UTC-5 in January
  PERFORM t.eq(public.sever_window_at(s, ny, '2026-01-06 04:00:00+00'), TRUE, 'Mon 23:00 local');
  PERFORM t.eq(public.sever_window_at(s, ny, '2026-01-06 06:00:00+00'), TRUE, 'Tue 01:00 local, after a Monday start');
  PERFORM t.eq(public.sever_window_at(s, ny, '2026-01-06 07:00:00+00'), FALSE, 'Tue 02:00 local, end is exclusive');
  PERFORM t.eq(public.sever_window_at(s, ny, '2026-01-05 06:00:00+00'), FALSE, 'Mon 01:00 local, no Sunday start');
  PERFORM t.eq(public.sever_window_at(s, ny, '2026-01-05 18:00:00+00'), FALSE, 'Mon 13:00 local');
  PERFORM t.eq(public.sever_window_at(s, ny, '2026-01-06 02:00:00+00'), TRUE, 'Mon 21:00 local, start is inclusive');
  PERFORM t.eq(public.sever_window_at(s, ny, '2026-01-06 01:59:00+00'), FALSE, 'Mon 20:59 local');
  PERFORM t.eq(public.sever_window_at(s, 'Asia/Tokyo', '2026-01-06 04:00:00+00'), FALSE, 'same instant is Tue 13:00 in Tokyo');
  PERFORM t.eq(public.sever_window_at('{"start":"09:00","end":"09:00","days":[2]}', 'UTC', '2026-01-06 15:00:00+00'), TRUE, 'start = end means all day on listed days');
  PERFORM t.eq(public.sever_window_at('{"start":"09:00","end":"09:00","days":[2]}', 'UTC', '2026-01-05 15:00:00+00'), FALSE, 'start = end, unlisted day');
  PERFORM t.eq(public.sever_window_at('{"start":"09:00","end":"17:00","days":[]}', 'UTC', '2026-01-04 12:00:00+00'), TRUE, 'empty days is every day');
  PERFORM t.eq(public.sever_window_at('{"start":"09:00","end":"17:00"}', 'UTC', '2026-01-04 17:00:00+00'), FALSE, 'daytime end is exclusive');
  PERFORM t.eq(public.sever_window_at(NULL, NULL, now()), TRUE, 'no schedule is unlocked');
  PERFORM t.eq(public.sever_window_at(s, NULL, now()), FALSE, 'schedule without time zone is locked');
  PERFORM t.eq(public.sever_in_unlock_window(t.win(-1, 1), 'UTC'), TRUE, 'in_unlock_window uses now()');
END $$;

-- 5. The queue: forced apply_after and user_id, and who can see what
DO $$
DECLARE
  a UUID := t.mk(t.win(2, 3), 'UTC');
  b UUID := t.mk(t.win(2, 3), 'UTC');
  v_id UUID;
  v_row public.pending_changes;
  v_n INTEGER;
BEGIN
  PERFORM t.as_user(a);
  INSERT INTO public.pending_changes (user_id, change, label, apply_after, created_at)
  VALUES (b, '{"op":"set_limit","minutes":200}', 'raise', now() - interval '3 days', now() - interval '5 days')
  RETURNING * INTO v_row;
  PERFORM t.eq(v_row.user_id, a, 'user_id forced to the caller');
  IF v_row.apply_after < now() + interval '23 hours 59 minutes' OR v_row.apply_after > now() + interval '24 hours 1 minute' THEN
    RAISE EXCEPTION 'FAIL: apply_after not now + 24h: %', v_row.apply_after;
  END IF;
  IF v_row.created_at < now() - interval '1 minute' THEN RAISE EXCEPTION 'FAIL: created_at not forced'; END IF;
  v_id := v_row.id;
  PERFORM t.eq((SELECT count(*)::int FROM public.pending_changes), 1, 'a sees own row');

  UPDATE public.pending_changes SET apply_after = now() WHERE id = v_id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM t.eq(v_n, 0, 'clients cannot update rows');

  PERFORM t.eq(public.apply_pending(), 0, 'nothing matured yet');

  RESET ROLE;
  PERFORM t.as_user(b);
  PERFORM t.eq((SELECT count(*)::int FROM public.pending_changes), 0, 'b cannot read a rows');
  DELETE FROM public.pending_changes WHERE id = v_id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM t.eq(v_n, 0, 'b cannot cancel a rows');
  RESET ROLE;
  UPDATE public.pending_changes SET apply_after = now() - interval '1 hour' WHERE id = v_id;
  PERFORM t.as_user(b);
  PERFORM t.eq(public.apply_pending(), 0, 'b cannot apply a rows');
  RESET ROLE;
  PERFORM t.eq((SELECT daily_limit_minutes FROM public.settings WHERE user_id = a), 80, 'a limit untouched');
  PERFORM t.eq((SELECT daily_limit_minutes FROM public.settings WHERE user_id = b), 80, 'b limit untouched');
  PERFORM t.eq((SELECT count(*)::int FROM public.pending_changes WHERE id = v_id), 1, 'row still queued');

  PERFORM t.as_user(a);
  DELETE FROM public.pending_changes WHERE id = v_id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM t.eq(v_n, 1, 'a can cancel own row');
  RESET ROLE;
END $$;

-- 6. apply_pending: matured rows only, current rows, oldest first
DO $$
DECLARE
  a UUID := t.mk(t.win(2, 3), 'UTC');
  b UUID := t.mk(t.win(2, 3), 'UTC');
BEGIN
  -- the insert trigger sets the dates, so queue first and age the rows after
  PERFORM t.queue(a, '{"op":"set_limit","minutes":50}', 'newer');
  PERFORM t.queue(a, '{"op":"set_limit","minutes":200}', 'older');
  PERFORM t.queue(a, '{"op":"budget_remove","site":"a.com"}', 'matured');
  PERFORM t.queue(a, '{"op":"budget_remove","site":"b.com"}', 'not matured');
  PERFORM t.queue(a, '{"op":"budget_remove","site":"gone.com"}', 'missing target');
  PERFORM t.queue(b, '{"op":"set_limit","minutes":10}', 'b matured');
  UPDATE public.pending_changes SET created_at = now() - interval '2 days', apply_after = now() - interval '1 day' WHERE label = 'newer';
  UPDATE public.pending_changes SET created_at = now() - interval '3 days', apply_after = now() - interval '2 days'
    WHERE label IN ('older', 'matured', 'missing target', 'b matured');
  -- a site added after queueing survives
  UPDATE public.settings SET budget_sites = budget_sites || 'late.com'::text WHERE user_id = a;
  PERFORM t.as_user(a);
  PERFORM t.eq(public.apply_pending(), 4, 'four of a rows applied (a site that is already gone is a harmless no-op)');
  RESET ROLE;
  PERFORM t.eq((SELECT daily_limit_minutes FROM public.settings WHERE user_id = a), 50, 'newer set_limit wins');
  PERFORM t.eq((SELECT budget_sites FROM public.settings WHERE user_id = a), ARRAY['b.com', 'late.com'], 'removed one site, late one survives');
  PERFORM t.eq((SELECT count(*)::int FROM public.pending_changes WHERE user_id = a), 1, 'only the unmatured row is left');
  PERFORM t.eq((SELECT label FROM public.pending_changes WHERE user_id = a), 'not matured', 'unmatured row kept');
  PERFORM t.eq((SELECT daily_limit_minutes FROM public.settings WHERE user_id = b), 80, 'b untouched by a apply');
  PERFORM t.eq((SELECT count(*)::int FROM public.pending_changes WHERE user_id = b), 1, 'b row still queued');
  PERFORM t.locked('UPDATE public.settings SET daily_limit_minutes = 500 WHERE user_id = {u}', a);
END $$;

-- 7. apply_pending: every other op, while locked
DO $$
DECLARE
  a UUID := t.mk(t.win(2, 3), 'UTC');
  b UUID := t.mk(t.win(2, 3), 'UTC');
  v_site UUID; v_page UUID; v_b UUID;
  v_sched JSONB := '{"start":"01:00","end":"02:00","days":[]}';
BEGIN
  SELECT id INTO v_site FROM public.blocks WHERE user_id = a AND kind = 'site';
  SELECT id INTO v_page FROM public.blocks WHERE user_id = a AND kind = 'page';
  SELECT id INTO v_b FROM public.blocks WHERE user_id = b AND kind = 'site';
  PERFORM t.queue(a, c, 'x') FROM unnest(ARRAY[
    '{"op":"set_delay","seconds":5}',
    '{"op":"set_window","minutes":30}',
    '{"op":"term_remove","person":"Jane","term":"jd"}',
    '{"op":"focus_site_remove","site":"x.com"}',
    format('{"op":"blocks_delete","ids":["%s","%s"]}', v_site, v_b),
    '{"op":"allow_add","target":"free.com"}',
    format('{"op":"block_update","id":"%s","updates":{"target":"moved.com","person":null,"user_id":"%s"}}', v_page, b),
    format('{"op":"block_update","id":"%s","updates":{"target":"nope.com"}}', gen_random_uuid()),
    format('{"op":"unlock_schedule","schedule":%s}', v_sched),
    '{"op":"yt_schedule","schedule":null}',
    '{"op":"time_zone","tz":"Asia/Tokyo"}',
    '{"op":"mystery"}'
  ]) c;
  UPDATE public.pending_changes SET apply_after = now() - interval '1 hour';
  PERFORM t.as_user(a);
  PERFORM t.eq(public.apply_pending(), 10, 'ten ops applied; the missing block and the unknown op are skipped');
  RESET ROLE;
  PERFORM t.eq((SELECT count(*)::int FROM public.pending_changes WHERE user_id = a), 0, 'all rows removed');
  PERFORM t.eq((SELECT open_delay_seconds FROM public.settings WHERE user_id = a), 5, 'set_delay');
  PERFORM t.eq((SELECT access_window_minutes FROM public.settings WHERE user_id = a), 30, 'set_window');
  PERFORM t.eq((SELECT person_terms FROM public.settings WHERE user_id = a), '{"Jane": ["jane"]}'::jsonb, 'term_remove');
  PERFORM t.eq((SELECT focus_config FROM public.settings WHERE user_id = a), '{"sites": ["y.com"]}'::jsonb, 'focus_site_remove');
  PERFORM t.eq((SELECT count(*)::int FROM public.blocks WHERE id = v_site), 0, 'blocks_delete own');
  PERFORM t.eq((SELECT count(*)::int FROM public.blocks WHERE id = v_b), 1, 'blocks_delete leaves other users alone');
  PERFORM t.eq((SELECT count(*)::int FROM public.blocks WHERE user_id = a AND kind = 'allow' AND target = 'free.com'), 1, 'allow_add');
  PERFORM t.eq((SELECT target FROM public.blocks WHERE id = v_page), 'moved.com', 'block_update target');
  PERFORM t.eq((SELECT person FROM public.blocks WHERE id = v_page), NULL::text, 'block_update person cleared');
  PERFORM t.eq((SELECT user_id FROM public.blocks WHERE id = v_page), a, 'block_update ignores unsafe columns');
  PERFORM t.eq((SELECT settings_unlock_schedule FROM public.settings WHERE user_id = a), v_sched, 'unlock_schedule');
  PERFORM t.eq((SELECT yt_minimize_schedule IS NULL FROM public.settings WHERE user_id = a), TRUE, 'yt_schedule null');
  PERFORM t.eq((SELECT time_zone FROM public.settings WHERE user_id = a), 'Asia/Tokyo', 'time_zone');
END $$;

-- 8. Who may call what
DO $$
BEGIN
  PERFORM t.eq(has_function_privilege('authenticated', 'public.sever_window_at(jsonb,text,timestamptz)', 'EXECUTE'), FALSE, 'window_at is internal');
  PERFORM t.eq(has_function_privilege('authenticated', 'public.apply_pending()', 'EXECUTE'), TRUE, 'apply_pending is callable');
  PERFORM t.eq(has_function_privilege('anon', 'public.apply_pending()', 'EXECUTE'), FALSE, 'anon cannot apply');
END $$;
