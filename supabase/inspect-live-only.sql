-- ============================================================
-- READ-ONLY inspection of tables that exist only on the live project
-- ============================================================
-- Covers: sbg_applications, site_config, event_suggestions,
--         certificate_attendance, storage bucket "resumes".
-- Run in the Supabase SQL Editor and paste ALL result sets back so the
-- lock-down migration (if needed) can be written against the real schema.
-- This script only SELECTs. It changes nothing.
-- ============================================================

-- 1. Do the tables exist, and is RLS on?
SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN ('sbg_applications', 'site_config', 'event_suggestions', 'certificate_attendance')
ORDER BY c.relname;

-- 2. Columns (needed to formalize sbg_applications / site_config)
SELECT table_name, ordinal_position, column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN ('sbg_applications', 'site_config', 'event_suggestions', 'certificate_attendance')
ORDER BY table_name, ordinal_position;

-- 3. RLS policies
SELECT tablename, policyname, permissive, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('sbg_applications', 'site_config', 'event_suggestions', 'certificate_attendance')
ORDER BY tablename, policyname;

-- 4. Table grants to anon / authenticated
SELECT table_name, grantee, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name IN ('sbg_applications', 'site_config', 'event_suggestions', 'certificate_attendance')
  AND grantee IN ('anon', 'authenticated', 'PUBLIC')
ORDER BY table_name, grantee, privilege_type;

-- 5. Row counts (no row contents)
SELECT 'sbg_applications' AS table_name, count(*) FROM public.sbg_applications
UNION ALL SELECT 'site_config', count(*) FROM public.site_config
UNION ALL SELECT 'event_suggestions', count(*) FROM public.event_suggestions
UNION ALL SELECT 'certificate_attendance', count(*) FROM public.certificate_attendance;

-- 6. site_config keys only (values are not selected)
SELECT * FROM (SELECT to_jsonb(s) - 'value' AS row_without_value FROM public.site_config s) t LIMIT 50;

-- 7. Storage bucket "resumes": must be private
SELECT id, name, public, file_size_limit, allowed_mime_types
FROM storage.buckets
WHERE id = 'resumes' OR name = 'resumes';

-- 8. Storage policies that mention the resumes bucket
SELECT policyname, cmd, roles, qual, with_check
FROM pg_policies
WHERE schemaname = 'storage' AND tablename = 'objects'
  AND (coalesce(qual, '') ILIKE '%resumes%' OR coalesce(with_check, '') ILIKE '%resumes%');
