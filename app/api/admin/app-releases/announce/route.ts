// ============================================================
// POST /api/admin/app-releases/announce — "update available" push
// ============================================================
//
//   SUPER ADMIN only. Body (JSON):
//     { "kind": "apk", "versionCode": 2 }
//     { "kind": "ota", "groupId": "<EAS update group id>", "versionName": "1.0.1" }
//
// Sends one push (and inbox row) to every admin, super admin and active media
// member who has not muted "App updates". Idempotent per release: a second
// call for the same version code or update group creates nothing and answers
// { already: true }. Text for an APK comes from the app_releases row.
//
// Called by scripts/publish-app-release.mjs --announce and by the app repo's
// `npm run update:production`. A Bearer token works (send X-Client: android).
//
// Until supabase/migrations/20261213000001_app_update_notification.sql is
// applied the rows cannot be created: the route answers 503 schema_not_updated.
//
// ============================================================
import { NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { SUPER_ADMIN_ONLY } from "@/lib/auth/roles";
import { recordAudit } from "@/lib/audit/record";
import { announceAuditMetadata, announceParams, dedupeKeyFor, validateAnnounceInput, type AnnounceRelease } from "@/lib/app/announce";
import { fail, ok } from "@/lib/app/http";
import { notifyEvent } from "@/lib/notifications/server";
import { getAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const auth = await requireRole(SUPER_ADMIN_ONLY);
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  const parsed = validateAnnounceInput(body);
  if (!parsed.ok) return fail(400, parsed.error, "invalid_request");
  const input = parsed.value;

  let release: AnnounceRelease | null = null;
  if (input.kind === "apk") {
    const db = getAdminClient();
    if (!db) return fail(503, "Database is not configured.", "unavailable");
    const { data, error } = await db
      .from("app_releases")
      .select("version_name, is_mandatory, withdrawn_at")
      .eq("version_code", input.versionCode)
      .maybeSingle();
    if (error) return fail(503, "Could not read the release.", "unavailable");
    if (!data || data.withdrawn_at) return fail(404, "No published release has that version code.", "release_not_found");
    release = { version_name: data.version_name as string, is_mandatory: data.is_mandatory === true };
  }

  const dedupeKey = dedupeKeyFor(input);
  const resourceId = input.kind === "apk" ? String(input.versionCode) : input.groupId;
  const result = await notifyEvent({
    type: "app_update",
    actorId: null,
    dedupeKey,
    params: announceParams(input, release),
  });
  const counts = { recipients: result.recipients, created: result.created, duplicates: result.duplicates };

  if (result.recipients > 0 && result.created === 0 && result.duplicates === 0 && result.failed > 0) {
    await recordAudit(auth.session, {
      action: "app_release.announce",
      resourceId,
      result: "FAILURE",
      metadata: { ...announceAuditMetadata(input, release, counts), failed: result.failed },
    });
    return fail(503, "Run migration 20261213000001_app_update_notification.sql first.", "schema_not_updated");
  }

  await recordAudit(auth.session, {
    action: "app_release.announce",
    resourceId,
    result: "SUCCESS",
    metadata: announceAuditMetadata(input, release, counts),
  });
  return ok({ ...counts, already: result.created === 0 && result.duplicates > 0 });
}
