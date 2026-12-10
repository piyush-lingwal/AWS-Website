-- ============================================================
-- top_performers: admins only
-- ============================================================
-- 20261018000003 created the policy "Admin full access top_performers"
-- with USING (true) TO authenticated, so ANY signed-in user (including media
-- members) could read and write the table through PostgREST. All app code
-- reaches this table with the service-role client behind requireAdmin(),
-- so restricting the policy to is_admin() changes nothing for the website.
--
-- Idempotent and safe to re-run. Apply by hand in the Supabase SQL Editor
-- (see supabase/README.md).
-- ============================================================

ALTER TABLE public.top_performers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admin full access top_performers" ON public.top_performers;
DROP POLICY IF EXISTS "admins_all" ON public.top_performers;

CREATE POLICY "admins_all" ON public.top_performers
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

NOTIFY pgrst, 'reload schema';
