-- ============================================================
-- site_config: the single source for the registration switch
-- ============================================================
-- The table already exists on the live project (it was created by hand and has
-- no earlier migration). This formalizes it so a fresh database gets it too:
--
--   key         TEXT PRIMARY KEY            e.g. 'recruitment_status'
--   value       JSONB                       for recruitment_status:
--                                           { "status_mode": "open|closed|upcoming|auto",
--                                             "registration_start_date": "DD-MM-YYYY[ HH:mm:ss]",
--                                             "registration_end_date":   "DD-MM-YYYY[ HH:mm:ss]" }
--   updated_at  TIMESTAMPTZ
--   updated_by  UUID -> auth.users          who flipped the switch last
--
-- NO SEED ROW on purpose: while the 'recruitment_status' row is missing, the
-- website falls back to the NEXT_PUBLIC_RECRUITMENT_STATUS environment variable,
-- so applying this migration changes nothing by itself.
--
-- Server-only: RLS on, no policies, no grants for anon/authenticated. The only
-- code that touches this table is server-side and uses the service-role key
-- (app/api/recruitment-status, lib/recruitment/server.ts).
--
-- BEFORE the first use of the switch: align the row with production. Either
-- leave the row absent (env var keeps deciding) or insert it with the value
-- production shows today, for example:
--   INSERT INTO public.site_config (key, value)
--   VALUES ('recruitment_status', '{"status_mode":"open"}'::jsonb)
--   ON CONFLICT (key) DO NOTHING;
--
-- Idempotent and safe to re-run. Existing rows are untouched.
-- Apply by hand in the Supabase SQL Editor (see supabase/README.md).
-- ============================================================

CREATE TABLE IF NOT EXISTS public.site_config (
  key         TEXT PRIMARY KEY,
  value       JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.site_config ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE public.site_config ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

-- Server-only: RLS on, every policy dropped, no direct grants.
ALTER TABLE public.site_config ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT policyname FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'site_config'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.site_config', pol.policyname);
  END LOOP;
END
$$;

REVOKE ALL ON public.site_config FROM anon, authenticated;

NOTIFY pgrst, 'reload schema';