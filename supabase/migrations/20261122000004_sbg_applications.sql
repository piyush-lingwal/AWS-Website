-- ============================================================
-- sbg_applications: formalize the registration table + review fields
-- ============================================================
-- The table already exists on the live project (created by hand, no earlier
-- migration). The columns below are the ones app/api/register/route.ts writes.
-- Checked against the live schema (inspect-live-only.sql, 2026-12-09) and
-- applied to AWS SBG on 2026-12-09. Before this, RLS was OFF and anon had full
-- access. Everything here is conservative:
--
--   * CREATE TABLE IF NOT EXISTS: a fresh database gets the table, the live
--     one is left alone.
--   * Only ADD COLUMN IF NOT EXISTS for the review fields, resume_path and
--     created_at. Existing columns, types and data are never changed.
--   * The application code reads rows defensively (lib/applications/types.ts),
--     so a different id type (uuid or bigint) or an email column called
--     university_email still works.
--
-- New columns
--   review_status  new | shortlisted | accepted | rejected   (default 'new')
--   review_note    private note, <= 2000 characters
--   reviewed_by    auth user who last reviewed
--   reviewed_at    when
--   resume_path    path in the PRIVATE `resumes` bucket (the server signs
--                  10-minute links; resume_url holds an old 1-year link)
--   created_at     submission time (existing rows are backfilled from
--                  date + time when those columns can be read, else now())
--
-- Server-only: RLS on, every policy dropped, no grants for anon/authenticated.
-- Every code path (the public form, admin list/review/delete) uses the
-- service-role key. CONFIRM before applying that nothing else (for example
-- an anon-key client) reads or writes this table: app/api/register/route.ts is
-- the only writer in this repository.
--
-- ALSO CONFIRM the `resumes` storage bucket is PRIVATE (Storage -> resumes ->
-- Public bucket off). This migration does not change buckets.
--
-- Idempotent and safe to re-run. Apply by hand in the Supabase SQL Editor
-- (see supabase/README.md).
-- ============================================================

CREATE TABLE IF NOT EXISTS public.sbg_applications (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name     TEXT NOT NULL,
  email         TEXT NOT NULL,
  phone_number  TEXT,
  roll_number   TEXT,
  resume_url    TEXT,
  course        TEXT,
  branch        TEXT,
  year          TEXT,
  wing          TEXT,
  date          DATE NOT NULL DEFAULT CURRENT_DATE,
  time          TEXT NOT NULL DEFAULT '00:00'
);

ALTER TABLE public.sbg_applications ADD COLUMN IF NOT EXISTS review_status TEXT NOT NULL DEFAULT 'new';
ALTER TABLE public.sbg_applications ADD COLUMN IF NOT EXISTS review_note   TEXT;
ALTER TABLE public.sbg_applications ADD COLUMN IF NOT EXISTS reviewed_by   UUID REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.sbg_applications ADD COLUMN IF NOT EXISTS reviewed_at   TIMESTAMPTZ;
ALTER TABLE public.sbg_applications ADD COLUMN IF NOT EXISTS resume_path   TEXT;
ALTER TABLE public.sbg_applications ADD COLUMN IF NOT EXISTS created_at    TIMESTAMPTZ;

-- Backfill created_at once, then make it default to now().
-- On live, "time" is TEXT ("HH:MM", written by /api/register from the UTC clock),
-- so the stored date + time are read as UTC. Rows with an unreadable time fall
-- back to midnight of their own date, never to now(). (Applied this way on
-- AWS SBG on 2026-12-09: all 35 existing rows kept their own date and time.)
UPDATE public.sbg_applications
   SET created_at = CASE
     WHEN "date" IS NOT NULL AND coalesce("time"::text, '') ~ '^\d{1,2}:\d{2}(:\d{2})?$'
       THEN ("date"::text || ' ' || "time"::text || '+00')::timestamptz
     WHEN "date" IS NOT NULL THEN ("date"::text || ' 00:00+00')::timestamptz
     ELSE now()
   END
 WHERE created_at IS NULL;
ALTER TABLE public.sbg_applications ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE public.sbg_applications ALTER COLUMN created_at SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.sbg_applications'::regclass
      AND conname = 'sbg_applications_review_status_check'
  ) THEN
    ALTER TABLE public.sbg_applications
      ADD CONSTRAINT sbg_applications_review_status_check
      CHECK (review_status IN ('new', 'shortlisted', 'accepted', 'rejected'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.sbg_applications'::regclass
      AND conname = 'sbg_applications_review_note_len'
  ) THEN
    ALTER TABLE public.sbg_applications
      ADD CONSTRAINT sbg_applications_review_note_len
      CHECK (review_note IS NULL OR char_length(review_note) <= 2000);
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_sbg_applications_created
  ON public.sbg_applications (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_sbg_applications_review_status
  ON public.sbg_applications (review_status);

-- Server-only: RLS on, no policies, no direct grants.
ALTER TABLE public.sbg_applications ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT policyname FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'sbg_applications'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.sbg_applications', pol.policyname);
  END LOOP;
END
$$;

REVOKE ALL ON public.sbg_applications FROM anon, authenticated;

NOTIFY pgrst, 'reload schema';