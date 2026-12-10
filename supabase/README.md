# Supabase SQL

All schema changes live in `supabase/migrations/`, in filename (timestamp) order.
There is no Supabase CLI config, so apply each file by hand in the SQL Editor
(or through the Supabase MCP) and run them in order on a new database.

| File | Notes |
|---|---|
| `20260929000001_base_schema` | Base tables (events, participants, attendance, certificates, portal config, audit log). Empty databases only; runs in one transaction and changes nothing if the tables already exist |
| `20261013000001_team_members` | Not re-runnable (`CREATE TABLE` without `IF NOT EXISTS`) |
| `20261017000001` onward | Admin users, RLS lock-down, media, certificates |
| `20261018000003_top_performers` | Top performers and excellence certificates |
| `20261119000001_team_members_redefine` | Drops `team_members` and recreates it (name, email, course, branch, role, wing, picture_url). **Deletes all team rows.** Safe to re-run |
| `20261112000001_media_supabase_source` | Supabase Storage as a media source (two buckets). Safe to re-run |

`seed-admins.sql` is not a migration. It is a one-off script you edit (add the
admin emails) and run manually, so it stays in this folder, outside `migrations/`.

## Android admin app migrations: applied to AWS SBG
Applied with the Supabase MCP on 2026-12-09/10 to project `AWS SBG` (`szzjbjzardmqesiyblux`). Row counts were checked before and after every step: no row was deleted or changed except the intended backfills (35 applications got `created_at` from their own `date` + `time`, read as UTC, and `review_status = new`; 26 audit rows got `client = web`).

| Migration | What it did |
|---|---|
| `20261121000001_top_performers_admins_only` | Replaced the `USING (true)` policy with `admins_all` (`is_admin()`) |
| `20261121000002_audit_logs_actor_and_server_only` | Added `actor_email`, `actor_role`, `client`, `device_id` + indexes; `audit_logs` is now server-only |
| `20261122000001_app_devices_and_releases` | Created `app_devices`, `app_releases`, the `audit_logs.device_id` FK and `revoke_auth_session()` (service role only) |
| `20261122000002_notifications` | Created `notifications`, `notification_preferences`, `push_deliveries` (server-only) |
| `20261122000003_site_config` | Added `updated_by`; `site_config` is now server-only. Its 4 rows (incl. `recruitment_status`) are unchanged, so the Registrations switch starts at the current production value |
| `20261122000004_sbg_applications` | Added review fields, `resume_path`, `created_at`. Before this, **RLS was OFF and anon had full read/write access**; now server-only |
| `20261122000005_security_hardening` | `event_suggestions` server-only; pinned `search_path` on `set_updated_at` / `handle_updated_at`; `rls_auto_enable()` no longer callable over the API (the `ensure_rls` event trigger still works) |

Live findings (`inspect-live-only.sql`, 2026-12-09): `resumes` bucket is private; `certificate_attendance` does not exist on live; `sbg_applications.time` is TEXT. The repo files were adjusted to match what was applied.

Still to do by hand:
- Verify remote sign-out after the website is deployed: sign in on a test device, revoke it from Devices, confirm its next API call is rejected.
- Optional: turn on leaked-password protection (Dashboard -> Authentication -> Passwords).
- `scripts/publish-app-release.mjs`: run only after the APK is in a GitHub Release of the app repo (`--dry-run` first; `--mandatory` blocks every older build).

| Android app release (user-only) | Create the Expo account and EAS project, back up the signing keystore, build the APK with `eas build --profile production`, attach it to a GitHub Release of the app repo, then run `publish-app-release.mjs` (row above) and deploy the website so `/admin/app` is live. Full checklist: `docs/mobile-app.md` in the app repo. Optional env var: `NEXT_PUBLIC_ANDROID_APP_REPO_URL` (defaults to `https://github.com/piyush-lingwal/SBG-Admin-App`) |
