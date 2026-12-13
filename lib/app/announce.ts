// ============================================================
// "Update available" announcements — PURE logic (no framework or Node imports)
// ============================================================
//
// POST /api/admin/app-releases/announce sends one push per release:
//   apk   a published row of public.app_releases, identified by version_code
//   ota   an EAS Update group, identified by its group id (a UUID)
//
// The dedupe key makes the announcement idempotent (see notify.ts dedupeKey).
// Notification text comes from the database row for an APK and never from
// the request body.
//
// Tested by tests/app/announce.test.ts.
//
// ============================================================
import type { Validation } from "./releases.ts";

export type AnnounceInput =
  | { kind: "apk"; versionCode: number }
  | { kind: "ota"; groupId: string; versionName: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERSION_NAME = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,39}$/;

export function validateAnnounceInput(raw: unknown): Validation<AnnounceInput> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "Send a JSON object." };
  const body = raw as Record<string, unknown>;
  if (body.kind === "apk") {
    const code = body.versionCode;
    if (typeof code !== "number" || !Number.isInteger(code) || code < 1 || code > 2_100_000_000) {
      return { ok: false, error: "versionCode must be a positive whole number." };
    }
    return { ok: true, value: { kind: "apk", versionCode: code } };
  }
  if (body.kind === "ota") {
    const groupId = typeof body.groupId === "string" ? body.groupId.trim() : "";
    if (!UUID.test(groupId)) return { ok: false, error: "groupId must be an EAS update group id (a UUID)." };
    let versionName: string | null = null;
    if (body.versionName !== undefined && body.versionName !== null) {
      const v = typeof body.versionName === "string" ? body.versionName.trim() : "";
      if (!VERSION_NAME.test(v)) return { ok: false, error: "versionName must be 1 to 40 characters such as 1.0.0." };
      versionName = v;
    }
    return { ok: true, value: { kind: "ota", groupId: groupId.toLowerCase(), versionName } };
  }
  return { ok: false, error: 'kind must be "apk" or "ota".' };
}

/** Stable per release; at most 80 characters (the group_key limit). */
export function dedupeKeyFor(input: AnnounceInput): string {
  const key = input.kind === "apk" ? `app_update:apk:${input.versionCode}` : `app_update:ota:${input.groupId.toLowerCase()}`;
  return key.slice(0, 80);
}

/** The part of an app_releases row that the announcement text uses. */
export interface AnnounceRelease {
  version_name: string;
  is_mandatory: boolean;
}

/** Catalogue params for the app_update notification. APK values come from the DB row only. */
export function announceParams(
  input: AnnounceInput,
  release: AnnounceRelease | null
): Record<string, string | number | null | undefined> {
  if (input.kind === "ota") return { kind: "ota", version: input.versionName };
  return { kind: "apk", version: release?.version_name, mandatory: release?.is_mandatory ? 1 : 0 };
}

export function announceAuditMetadata(
  input: AnnounceInput,
  release: AnnounceRelease | null,
  counts: { recipients: number; created: number; duplicates: number }
): Record<string, unknown> {
  return input.kind === "apk"
    ? {
        kind: "apk",
        versionName: release?.version_name ?? null,
        versionCode: input.versionCode,
        recipients: counts.recipients,
        created: counts.created,
        duplicates: counts.duplicates,
      }
    : {
        kind: "ota",
        versionName: input.versionName,
        groupId: input.groupId,
        recipients: counts.recipients,
        created: counts.created,
        duplicates: counts.duplicates,
      };
}
