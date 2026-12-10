-- ============================================================
-- 20261122000005 — Security hardening (ADDITIVE, SAFE TO RE-RUN)
-- ============================================================
-- Fixes found by the Supabase security advisor after the Android app
-- migrations. Applied to AWS SBG on 2026-12-10. Changes no data.
--
--   * event_suggestions becomes server-only. Before, anon could read, update
--     and delete every row. The only writer is actions/suggest-event.ts,
--     which uses the service-role client, so the website is unaffected.
--   * set_updated_at() and handle_updated_at() get a pinned search_path
--     (bodies unchanged; they only set NEW.updated_at = NOW()).
--   * rls_auto_enable() (an event-trigger function behind the "ensure_rls"
--     event trigger, which turns RLS on for every new public table) is no
--     longer callable over the API. Event triggers do not need EXECUTE, so
--     the trigger keeps working. The function is created by Supabase, not by
--     this repo, hence the existence check.
--
-- Not changed on purpose: public.is_admin() stays executable by
-- authenticated, because every "admins_all" RLS policy calls it.
-- ============================================================

ALTER TABLE public.event_suggestions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Allow inserts for event suggestions" ON public.event_suggestions;
DROP POLICY IF EXISTS "Enable insert for authenticated users only" ON public.event_suggestions;
REVOKE ALL ON public.event_suggestions FROM anon, authenticated;

ALTER FUNCTION public.set_updated_at() SET search_path = '';
ALTER FUNCTION public.handle_updated_at() SET search_path = '';

DO $$
BEGIN
  IF to_regprocedure('public.rls_auto_enable()') IS NOT NULL THEN
    REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
  END IF;
END
$$;

NOTIFY pgrst, 'reload schema';
