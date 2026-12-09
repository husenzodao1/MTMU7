-- ============================================================================
-- 00103: The database kept small enough for a school of 1700 people on the
-- free plan (500 MB).
-- ============================================================================
-- Measured on a copy with a demonstration school (530 pupils, 471 parents,
-- 23 staff): a row of attendance takes 450 bytes with its indexes, a
-- notification 465, a line of the Telegram queue 350. A year of lessons
-- marked for 880 pupils is some 750 000 attendance rows; every mark and
-- absence tells the pupil and both parents in the portal and both parents on
-- Telegram. Kept for ever, that is close to a gigabyte a year.
--
-- 1. Two indexes on attendance duplicate others (the unique key already
--    begins with student and date; the school is the same on every row), and
--    one on notifications repeats the per-person ones. They go.
-- 2. app.prune_history(), run every night by the notifications cron:
--      - notifications older than 30 days go (they were read, or never will be);
--      - Telegram messages sent more than 7 days ago go — the parent has them;
--      - the audit log keeps 400 days, a school year and its summer.
--    The audit log refuses any change or deletion, so the guard lets through
--    only the pruning itself, which marks its own transaction.

DROP INDEX IF EXISTS public.idx_attendance_student_date;
DROP INDEX IF EXISTS public.idx_attendance_school_date;
DROP INDEX IF EXISTS public.idx_notifications_school_user;

CREATE OR REPLACE FUNCTION public.prevent_audit_modification()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  -- Only the nightly pruning (app.prune_history) may remove old entries.
  IF TG_OP = 'DELETE' AND current_setting('app.pruning_history', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Audit logs cannot be modified or deleted';
END;
$$;

CREATE OR REPLACE FUNCTION app.prune_history()
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_notifications int;
  v_telegram int;
  v_audit int;
BEGIN
  DELETE FROM public.notifications WHERE created_at < now() - interval '30 days';
  GET DIAGNOSTICS v_notifications = ROW_COUNT;

  DELETE FROM public.telegram_outbox WHERE sent_at IS NOT NULL AND sent_at < now() - interval '7 days';
  GET DIAGNOSTICS v_telegram = ROW_COUNT;

  PERFORM set_config('app.pruning_history', 'on', true);
  DELETE FROM public.audit_logs WHERE created_at < now() - interval '400 days';
  GET DIAGNOSTICS v_audit = ROW_COUNT;
  PERFORM set_config('app.pruning_history', 'off', true);

  RETURN jsonb_build_object('notifications', v_notifications, 'telegram', v_telegram, 'audit', v_audit);
END;
$$;
REVOKE EXECUTE ON FUNCTION app.prune_history() FROM PUBLIC, anon, authenticated;

/** The same, for the nightly cron, which calls the API as service_role. */
CREATE OR REPLACE FUNCTION public.prune_history()
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$ SELECT app.prune_history() $$;
REVOKE EXECUTE ON FUNCTION public.prune_history() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prune_history() TO service_role;
