-- ============================================================
-- Android admin app: notification inbox, preferences and push deliveries
-- ============================================================
-- notifications             the inbox. One row per recipient. Groupable types
--                           (new applications, media uploads) share one row per
--                           10-minute window (group_key + group_count).
--                           Kept 90 days (cleaned by POST /api/cron/notifications).
-- notification_preferences  per user and type. push_enabled = FALSE mutes the
--                           PUSH only; the inbox still shows the notification.
-- push_deliveries           one row per (notification, device): pending / sent /
--                           delivered / failed, the Expo ticket id and the retry
--                           count. Kept 7 days.
--
-- All three are server-only: RLS on, no policies, no grants for
-- anon/authenticated. The website uses the service-role key behind
-- requireAdmin()/requireRole().
--
-- Needs 20261122000001_app_devices_and_releases (push_deliveries -> app_devices).
-- Idempotent and safe to re-run. Apply by hand in the Supabase SQL Editor
-- (see supabase/README.md).
-- ============================================================

CREATE TABLE IF NOT EXISTS public.notifications (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id  UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  type          TEXT NOT NULL,
  title         TEXT NOT NULL,
  body          TEXT NOT NULL,
  link          TEXT,
  actor_id      UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  group_key     TEXT,
  group_count   INTEGER NOT NULL DEFAULT 1,
  read_at       TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT notifications_type_check CHECK (type IN (
    'application_new', 'media_uploaded', 'attendance_changed', 'registration_changed',
    'event_deleted', 'bulk_deleted', 'application_deleted', 'media_account_changed'
  )),
  CONSTRAINT notifications_title_len CHECK (char_length(title) <= 120),
  CONSTRAINT notifications_body_len CHECK (char_length(body) <= 500),
  CONSTRAINT notifications_link_len CHECK (link IS NULL OR (char_length(link) <= 200 AND link LIKE '/%')),
  CONSTRAINT notifications_group_count_positive CHECK (group_count >= 1)
);

CREATE UNIQUE INDEX IF NOT EXISTS notifications_recipient_group_key
  ON public.notifications (recipient_id, group_key) WHERE group_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_recipient_updated
  ON public.notifications (recipient_id, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_recipient_unread
  ON public.notifications (recipient_id) WHERE read_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_updated
  ON public.notifications (updated_at);

CREATE TABLE IF NOT EXISTS public.notification_preferences (
  user_id       UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  type          TEXT NOT NULL,
  push_enabled  BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, type),
  CONSTRAINT notification_preferences_type_check CHECK (type IN (
    'application_new', 'media_uploaded', 'attendance_changed', 'registration_changed',
    'event_deleted', 'bulk_deleted', 'application_deleted', 'media_account_changed'
  ))
);

CREATE TABLE IF NOT EXISTS public.push_deliveries (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id  UUID NOT NULL REFERENCES public.notifications(id) ON DELETE CASCADE,
  device_id        UUID NOT NULL REFERENCES public.app_devices(id) ON DELETE CASCADE,
  status           TEXT NOT NULL DEFAULT 'pending',
  ticket_id        TEXT,
  error            TEXT,
  attempts         INTEGER NOT NULL DEFAULT 0,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT push_deliveries_status_check CHECK (status IN ('pending', 'sent', 'delivered', 'failed')),
  CONSTRAINT push_deliveries_notification_device_key UNIQUE (notification_id, device_id)
);

CREATE INDEX IF NOT EXISTS idx_push_deliveries_status_updated
  ON public.push_deliveries (status, updated_at);
CREATE INDEX IF NOT EXISTS idx_push_deliveries_created
  ON public.push_deliveries (created_at);

-- Server-only: RLS on, no policies, no direct grants.
ALTER TABLE public.notifications            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_deliveries          ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT policyname, tablename FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('notifications', 'notification_preferences', 'push_deliveries')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, pol.tablename);
  END LOOP;
END
$$;

REVOKE ALL ON public.notifications            FROM anon, authenticated;
REVOKE ALL ON public.notification_preferences FROM anon, authenticated;
REVOKE ALL ON public.push_deliveries          FROM anon, authenticated;

NOTIFY pgrst, 'reload schema';
