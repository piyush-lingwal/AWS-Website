-- Adds the 'app_update' notification type (update-available push).
-- Additive and re-runnable. Already included in 20261121000002_admin_app_backend.sql
-- for fresh databases; run this on an existing database (Supabase SQL editor).
-- Until it is applied, POST /api/admin/app-releases/announce answers 503 schema_not_updated.

BEGIN;

ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check CHECK (type IN (
    'application_new', 'media_uploaded', 'attendance_changed', 'registration_changed',
    'event_deleted', 'bulk_deleted', 'application_deleted', 'media_account_changed',
    'app_update'
  ));

ALTER TABLE public.notification_preferences
  DROP CONSTRAINT IF EXISTS notification_preferences_type_check;
ALTER TABLE public.notification_preferences
  ADD CONSTRAINT notification_preferences_type_check CHECK (type IN (
    'application_new', 'media_uploaded', 'attendance_changed', 'registration_changed',
    'event_deleted', 'bulk_deleted', 'application_deleted', 'media_account_changed',
    'app_update'
  ));

COMMIT;