-- ============================================================
-- Android admin app: device registry and app releases
-- ============================================================
-- app_devices   one row per (user, app installation): name, versions, push
--               token, last seen, sign-out / revoke markers.
-- app_releases  one row per published APK; the latest and the minimum
--               (highest mandatory) version drive the in-app update prompt
--               and the 426 version gate.
-- revoke_auth_session(session_id, user_id)
--               deletes an auth.sessions row so the access token of that
--               session stops validating (remote sign-out). service_role only.
--
-- Both tables are server-only: RLS on, no policies, no grants for
-- anon/authenticated. The website reads and writes them with the
-- service-role key behind requireAdmin()/requireRole().
--
-- Also adds the foreign key audit_logs.device_id -> app_devices(id)
-- (ON DELETE SET NULL) that 20261121000002 left out.
--
-- Idempotent and safe to re-run. Apply by hand in the Supabase SQL Editor
-- (see supabase/README.md), after 20261121000002.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.app_devices (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  installation_id  UUID NOT NULL,
  auth_session_id  UUID,
  device_name      TEXT,
  os_version       TEXT,
  app_version      TEXT,
  app_build        INTEGER,
  expo_push_token  TEXT,
  push_enabled     BOOLEAN NOT NULL DEFAULT TRUE,
  user_label       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  signed_out_at    TIMESTAMPTZ,
  revoked_at       TIMESTAMPTZ,
  revoked_by       UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  CONSTRAINT app_devices_user_installation_key UNIQUE (user_id, installation_id),
  CONSTRAINT app_devices_device_name_len CHECK (device_name IS NULL OR char_length(device_name) <= 80),
  CONSTRAINT app_devices_user_label_len CHECK (user_label IS NULL OR char_length(user_label) <= 60)
);

CREATE UNIQUE INDEX IF NOT EXISTS app_devices_expo_push_token_key
  ON public.app_devices (expo_push_token) WHERE expo_push_token IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_app_devices_user_last_seen
  ON public.app_devices (user_id, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS public.app_releases (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  version_name   TEXT NOT NULL,
  version_code   INTEGER NOT NULL,
  download_url   TEXT NOT NULL,
  release_notes  TEXT,
  is_mandatory   BOOLEAN NOT NULL DEFAULT FALSE,
  published_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_by   TEXT,
  withdrawn_at   TIMESTAMPTZ,
  CONSTRAINT app_releases_version_code_key UNIQUE (version_code),
  CONSTRAINT app_releases_version_code_positive CHECK (version_code > 0),
  CONSTRAINT app_releases_download_https CHECK (download_url ~* '^https://'),
  CONSTRAINT app_releases_notes_len CHECK (release_notes IS NULL OR char_length(release_notes) <= 2000)
);

-- Server-only: RLS on, no policies, no direct grants.
ALTER TABLE public.app_devices  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_releases ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT policyname, tablename FROM pg_policies
    WHERE schemaname = 'public' AND tablename IN ('app_devices', 'app_releases')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, pol.tablename);
  END LOOP;
END
$$;

REVOKE ALL ON public.app_devices  FROM anon, authenticated;
REVOKE ALL ON public.app_releases FROM anon, authenticated;

-- audit_logs.device_id -> app_devices(id)
-- No cleanup UPDATE: device_id is only ever written by the app-aware code, which
-- is deployed after this migration, so every existing value is NULL. (On AWS SBG,
-- applied 2026-12-09, all 26 rows had device_id NULL.) If the constraint fails
-- on another database, inspect the non-matching ids before clearing anything.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.audit_logs'::regclass
      AND conname = 'audit_logs_device_id_fkey'
  ) THEN
    ALTER TABLE public.audit_logs
      ADD CONSTRAINT audit_logs_device_id_fkey
      FOREIGN KEY (device_id) REFERENCES public.app_devices(id) ON DELETE SET NULL;
  END IF;
END
$$;

-- Remote sign-out: delete one auth session. Only the service role may call it.
CREATE OR REPLACE FUNCTION public.revoke_auth_session(p_session_id UUID, p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  removed INTEGER;
BEGIN
  DELETE FROM auth.sessions
  WHERE id = p_session_id
    AND user_id = p_user_id;
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed > 0;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_auth_session(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_auth_session(UUID, UUID) TO service_role;

NOTIFY pgrst, 'reload schema';
