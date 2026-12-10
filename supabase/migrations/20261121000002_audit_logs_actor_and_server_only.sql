-- ============================================================
-- audit_logs: who, from where, and server-only
-- ============================================================
-- Adds actor_email, actor_role, client (web / android / system) and device_id
-- so the activity log can show who did what and from which client.
--
--   * device_id has NO foreign key yet: public.app_devices does not exist
--     until the device-registry migration, which adds
--     FOREIGN KEY (device_id) REFERENCES public.app_devices(id) ON DELETE SET NULL.
--   * audit_logs becomes server-only: RLS stays ON, every policy is dropped
--     and anon/authenticated lose all privileges. The website writes and reads
--     it with the service-role key (lib/audit/record.ts, activity log API).
--
-- Idempotent and safe to re-run. Existing rows keep their data (client = 'web').
-- Apply by hand in the Supabase SQL Editor (see supabase/README.md).
-- ============================================================

ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS actor_email TEXT;
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS actor_role  TEXT;
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS client      TEXT NOT NULL DEFAULT 'web';
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS device_id   UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.audit_logs'::regclass
      AND conname = 'audit_logs_client_check'
  ) THEN
    ALTER TABLE public.audit_logs
      ADD CONSTRAINT audit_logs_client_check CHECK (client IN ('web', 'android', 'system'));
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_audit_logs_user_created
  ON public.audit_logs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_resource
  ON public.audit_logs (resource_type, resource_id);

-- Server-only: RLS on, no policies, no direct grants.
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT policyname FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'audit_logs'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.audit_logs', pol.policyname);
  END LOOP;
END
$$;

REVOKE ALL ON public.audit_logs FROM anon, authenticated;

NOTIFY pgrst, 'reload schema';
