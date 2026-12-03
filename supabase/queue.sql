-- 24-hour queue for loosening changes. Run once in the Supabase SQL Editor
-- after schema.sql. Safe to run again.

ALTER TABLE public.settings ADD COLUMN IF NOT EXISTS time_zone TEXT;

CREATE TABLE IF NOT EXISTS public.pending_changes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  change JSONB NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  apply_after TIMESTAMPTZ NOT NULL DEFAULT now() + interval '24 hours'
);

ALTER TABLE public.pending_changes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can read their own pending changes" ON public.pending_changes;
CREATE POLICY "Users can read their own pending changes"
  ON public.pending_changes FOR SELECT USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can queue their own pending changes" ON public.pending_changes;
CREATE POLICY "Users can queue their own pending changes"
  ON public.pending_changes FOR INSERT WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can cancel their own pending changes" ON public.pending_changes;
CREATE POLICY "Users can cancel their own pending changes"
  ON public.pending_changes FOR DELETE USING (auth.uid() = user_id);

-- Whatever the client sends, the row belongs to the caller and waits 24 hours.
CREATE OR REPLACE FUNCTION public.sever_pending_before_insert()
RETURNS TRIGGER AS $$
BEGIN
  NEW.user_id := auth.uid();
  NEW.created_at := now();
  NEW.apply_after := now() + interval '24 hours';
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

DROP TRIGGER IF EXISTS sever_pending_before_insert ON public.pending_changes;
CREATE TRIGGER sever_pending_before_insert
  BEFORE INSERT ON public.pending_changes
  FOR EACH ROW EXECUTE FUNCTION public.sever_pending_before_insert();

-- "HH:MM" to minutes since midnight
CREATE OR REPLACE FUNCTION public.sever_mins(t TEXT)
RETURNS INTEGER AS $$
  SELECT split_part(t, ':', 1)::integer * 60 + split_part(t, ':', 2)::integer;
$$ LANGUAGE sql IMMUTABLE SET search_path = '';

-- Same rules as schedActive in src/lib/utils/schedule.ts, at a given moment.
-- Internal: the triggers only ever call it with now(). A null schedule is
-- unlocked. A set schedule with no time zone counts as locked.
CREATE OR REPLACE FUNCTION public.sever_window_at(p_schedule JSONB, p_tz TEXT, p_at TIMESTAMPTZ)
RETURNS BOOLEAN AS $$
DECLARE
  v_days INTEGER[];
  v_st INTEGER;
  v_en INTEGER;
  v_local TIMESTAMP;
  v_now INTEGER;
  v_d INTEGER;
  v_y INTEGER;
BEGIN
  IF p_schedule IS NULL OR jsonb_typeof(p_schedule) = 'null' THEN
    RETURN TRUE;
  END IF;
  IF p_tz IS NULL OR p_tz = '' THEN
    RETURN FALSE;
  END IF;
  BEGIN
    IF jsonb_typeof(p_schedule->'days') = 'array' AND jsonb_array_length(p_schedule->'days') > 0 THEN
      SELECT array_agg(x::integer) INTO v_days FROM jsonb_array_elements_text(p_schedule->'days') x;
    ELSE
      v_days := ARRAY[0, 1, 2, 3, 4, 5, 6];
    END IF;
    v_st := public.sever_mins(p_schedule->>'start');
    v_en := public.sever_mins(p_schedule->>'end');
    v_local := p_at AT TIME ZONE p_tz;
  EXCEPTION WHEN OTHERS THEN
    RETURN FALSE;
  END;
  -- A schedule missing a time is never an open window: the lock fails closed.
  IF v_st IS NULL OR v_en IS NULL OR v_local IS NULL THEN
    RETURN FALSE;
  END IF;
  v_now := extract(hour FROM v_local)::integer * 60 + extract(minute FROM v_local)::integer;
  v_d := extract(dow FROM v_local)::integer;
  v_y := (v_d + 6) % 7;
  IF v_st = v_en THEN
    RETURN v_d = ANY (v_days);
  ELSIF v_st < v_en THEN
    RETURN v_d = ANY (v_days) AND v_now >= v_st AND v_now < v_en;
  END IF;
  RETURN (v_d = ANY (v_days) AND v_now >= v_st) OR (v_y = ANY (v_days) AND v_now < v_en);
END;
$$ LANGUAGE plpgsql STABLE SET search_path = '';

CREATE OR REPLACE FUNCTION public.sever_in_unlock_window(p_schedule JSONB, p_tz TEXT)
RETURNS BOOLEAN AS $$
  SELECT public.sever_window_at(p_schedule, p_tz, now());
$$ LANGUAGE sql STABLE SET search_path = '';

-- Is this a change that must wait? True when the lock is on, we are outside
-- the window, and nothing is being applied from the queue.
CREATE OR REPLACE FUNCTION public.sever_must_queue(p_user UUID, p_at TIMESTAMPTZ)
RETURNS BOOLEAN AS $$
DECLARE
  v_sched JSONB;
  v_tz TEXT;
BEGIN
  IF current_setting('sever.applying', true) = 'on' THEN
    RETURN FALSE;
  END IF;
  SELECT s.settings_unlock_schedule, s.time_zone INTO v_sched, v_tz
  FROM public.settings s WHERE s.user_id = p_user;
  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;
  RETURN NOT COALESCE(public.sever_window_at(v_sched, v_tz, p_at), FALSE);
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';

-- Does the update loosen settings? Table in the plan, column by column.
CREATE OR REPLACE FUNCTION public.sever_settings_loosens(o public.settings, n public.settings)
RETURNS BOOLEAN AS $$
DECLARE
  v_old JSONB;
  v_new JSONB;
BEGIN
  IF n.daily_limit_minutes > o.daily_limit_minutes THEN RETURN TRUE; END IF;
  IF COALESCE(n.open_delay_seconds, 30) < COALESCE(o.open_delay_seconds, 30) THEN RETURN TRUE; END IF;
  IF COALESCE(n.access_window_minutes, 5) > COALESCE(o.access_window_minutes, 5) THEN RETURN TRUE; END IF;
  IF EXISTS (SELECT unnest(o.budget_sites) EXCEPT SELECT unnest(n.budget_sites)) THEN RETURN TRUE; END IF;

  IF jsonb_typeof(o.person_terms) = 'object' AND EXISTS (
    SELECT 1
    FROM jsonb_each(o.person_terms) p(k, v),
      jsonb_array_elements(CASE WHEN jsonb_typeof(p.v) = 'array' THEN p.v ELSE '[]'::jsonb END) t(e)
    WHERE NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(n.person_terms -> p.k) = 'array' THEN n.person_terms -> p.k ELSE '[]'::jsonb END
      ) m(e)
      WHERE m.e = t.e
    )
  ) THEN RETURN TRUE; END IF;

  v_old := o.focus_config -> 'sites';
  v_new := CASE WHEN jsonb_typeof(n.focus_config -> 'sites') = 'array' THEN n.focus_config -> 'sites' ELSE '[]'::jsonb END;
  IF jsonb_typeof(v_old) = 'array' AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_old) t(e)
    WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_new) m(e) WHERE m.e = t.e)
  ) THEN RETURN TRUE; END IF;

  IF o.settings_unlock_schedule IS NOT NULL AND jsonb_typeof(o.settings_unlock_schedule) <> 'null'
     AND n.settings_unlock_schedule IS DISTINCT FROM o.settings_unlock_schedule THEN RETURN TRUE; END IF;
  IF o.yt_minimize_schedule IS NOT NULL AND jsonb_typeof(o.yt_minimize_schedule) <> 'null'
     AND n.yt_minimize_schedule IS DISTINCT FROM o.yt_minimize_schedule THEN RETURN TRUE; END IF;
  -- Any change of zone moves the window, even filling in an empty one: otherwise a zone whose
  -- window is open right now would unlock everything. With no lock it never has to wait.
  IF n.time_zone IS DISTINCT FROM o.time_zone THEN RETURN TRUE; END IF;
  RETURN FALSE;
END;
$$ LANGUAGE plpgsql IMMUTABLE SET search_path = '';

-- Deleting the settings row is refused while locked too: the extension would
-- recreate the defaults, which have no lock.
CREATE OR REPLACE FUNCTION public.sever_settings_guard()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.sever_must_queue(OLD.user_id, now()) THEN
      RAISE EXCEPTION 'locked: queue this change' USING ERRCODE = 'raise_exception';
    END IF;
    RETURN OLD;
  END IF;
  IF public.sever_settings_loosens(OLD, NEW) AND public.sever_must_queue(OLD.user_id, now()) THEN
    RAISE EXCEPTION 'locked: queue this change' USING ERRCODE = 'raise_exception';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

DROP TRIGGER IF EXISTS sever_settings_guard ON public.settings;
CREATE TRIGGER sever_settings_guard
  BEFORE UPDATE OR DELETE ON public.settings
  FOR EACH ROW EXECUTE FUNCTION public.sever_settings_guard();

CREATE OR REPLACE FUNCTION public.sever_blocks_guard()
RETURNS TRIGGER AS $$
DECLARE
  v_loosens BOOLEAN;
  v_user UUID;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_loosens := OLD.kind <> 'allow';
    v_user := OLD.user_id;
  ELSIF TG_OP = 'INSERT' THEN
    v_loosens := NEW.kind = 'allow';
    v_user := NEW.user_id;
  ELSE
    v_user := OLD.user_id;
    v_loosens := to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD)
      AND NOT (
        COALESCE(OLD.person, '') = '' AND COALESCE(NEW.person, '') <> ''
        AND (to_jsonb(NEW) - 'person') = (to_jsonb(OLD) - 'person')
      );
  END IF;
  IF v_loosens AND public.sever_must_queue(v_user, now()) THEN
    RAISE EXCEPTION 'locked: queue this change' USING ERRCODE = 'raise_exception';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

DROP TRIGGER IF EXISTS sever_blocks_guard ON public.blocks;
CREATE TRIGGER sever_blocks_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.blocks
  FOR EACH ROW EXECUTE FUNCTION public.sever_blocks_guard();

-- Applies the caller's queued changes whose 24 hours have passed, oldest
-- first, against the current rows. Returns how many it applied.
CREATE OR REPLACE FUNCTION public.apply_pending()
RETURNS INTEGER AS $$
DECLARE
  v_uid UUID := auth.uid();
  r RECORD;
  v_c JSONB;
  v_n INTEGER;
  v_count INTEGER := 0;
BEGIN
  IF v_uid IS NULL THEN
    RETURN 0;
  END IF;
  PERFORM set_config('sever.applying', 'on', true);
  FOR r IN
    SELECT p.id, p.change FROM public.pending_changes p
    WHERE p.user_id = v_uid AND p.apply_after <= now()
    ORDER BY p.created_at, p.id
    -- Two syncs at once (two profiles) each take different rows, so none applies twice.
    FOR UPDATE SKIP LOCKED
  LOOP
    v_c := r.change;
    v_n := 0;
    BEGIN
      CASE v_c ->> 'op'
        WHEN 'set_limit' THEN
          UPDATE public.settings SET daily_limit_minutes = (v_c ->> 'minutes')::integer, updated_at = now()
          WHERE user_id = v_uid;
        WHEN 'set_delay' THEN
          UPDATE public.settings SET open_delay_seconds = (v_c ->> 'seconds')::integer, updated_at = now()
          WHERE user_id = v_uid;
        WHEN 'set_window' THEN
          UPDATE public.settings SET access_window_minutes = (v_c ->> 'minutes')::integer, updated_at = now()
          WHERE user_id = v_uid;
        WHEN 'budget_remove' THEN
          UPDATE public.settings SET budget_sites = array_remove(budget_sites, v_c ->> 'site'), updated_at = now()
          WHERE user_id = v_uid;
        WHEN 'term_remove' THEN
          UPDATE public.settings SET updated_at = now(),
            person_terms = jsonb_set(person_terms, ARRAY[v_c ->> 'person'], COALESCE(
              (SELECT jsonb_agg(e) FROM jsonb_array_elements(person_terms -> (v_c ->> 'person')) e
               WHERE e <> to_jsonb(v_c ->> 'term')), '[]'::jsonb))
          WHERE user_id = v_uid AND jsonb_typeof(person_terms -> (v_c ->> 'person')) = 'array';
        WHEN 'focus_site_remove' THEN
          UPDATE public.settings SET updated_at = now(),
            focus_config = jsonb_set(focus_config, '{sites}', COALESCE(
              (SELECT jsonb_agg(e) FROM jsonb_array_elements(focus_config -> 'sites') e
               WHERE e <> to_jsonb(v_c ->> 'site')), '[]'::jsonb))
          WHERE user_id = v_uid AND jsonb_typeof(focus_config -> 'sites') = 'array';
        WHEN 'unlock_schedule' THEN
          UPDATE public.settings SET settings_unlock_schedule = NULLIF(v_c -> 'schedule', 'null'::jsonb), updated_at = now()
          WHERE user_id = v_uid;
        WHEN 'yt_schedule' THEN
          UPDATE public.settings SET yt_minimize_schedule = NULLIF(v_c -> 'schedule', 'null'::jsonb), updated_at = now()
          WHERE user_id = v_uid;
        WHEN 'time_zone' THEN
          UPDATE public.settings SET time_zone = v_c ->> 'tz', updated_at = now()
          WHERE user_id = v_uid;
        WHEN 'blocks_delete' THEN
          DELETE FROM public.blocks
          WHERE user_id = v_uid
            AND id IN (SELECT x::uuid FROM jsonb_array_elements_text(v_c -> 'ids') x);
        WHEN 'allow_add' THEN
          INSERT INTO public.blocks (user_id, kind, target) VALUES (v_uid, 'allow', v_c ->> 'target');
        WHEN 'block_update' THEN
          UPDATE public.blocks b SET
            kind = CASE WHEN v_c -> 'updates' ? 'kind' THEN v_c -> 'updates' ->> 'kind' ELSE b.kind END,
            target = CASE WHEN v_c -> 'updates' ? 'target' THEN v_c -> 'updates' ->> 'target' ELSE b.target END,
            person = CASE WHEN v_c -> 'updates' ? 'person' THEN v_c -> 'updates' ->> 'person' ELSE b.person END,
            schedule = CASE WHEN v_c -> 'updates' ? 'schedule' THEN NULLIF(v_c -> 'updates' -> 'schedule', 'null'::jsonb) ELSE b.schedule END
          WHERE b.user_id = v_uid AND b.id = (v_c ->> 'id')::uuid;
        ELSE
          RAISE EXCEPTION 'unknown op';
      END CASE;
      GET DIAGNOSTICS v_n = ROW_COUNT;
    EXCEPTION WHEN OTHERS THEN
      v_n := 0; -- a change that can't be applied is dropped, not retried forever
    END;
    IF v_n > 0 THEN
      v_count := v_count + 1;
    END IF;
    DELETE FROM public.pending_changes WHERE id = r.id;
  END LOOP;
  PERFORM set_config('sever.applying', 'off', true);
  RETURN v_count;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

REVOKE EXECUTE ON FUNCTION public.apply_pending() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_pending() TO authenticated;
REVOKE EXECUTE ON FUNCTION public.sever_window_at(JSONB, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.sever_must_queue(UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
