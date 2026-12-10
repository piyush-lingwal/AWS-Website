// ============================================================
// /api/app/devices
//   POST  register or refresh this installation (after sign-in / on resume)
//   GET   the signed-in user's own active devices
// ============================================================
//
// Needs X-Installation-Id (UUID). The push token is stored here but never
// returned. Every role may register a device (media members use the app too).
//
// ============================================================
import { NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { MEDIA_PORTAL_ROLES } from "@/lib/auth/roles";
import { getAdminClient } from "@/lib/supabase/admin";
import { fail, ok, requireInstallation } from "@/lib/app/http";
import { toDeviceDto, validateDeviceInput, type DeviceRow } from "@/lib/app/devices";

export const dynamic = "force-dynamic";

const COLUMNS =
  "id, user_id, installation_id, auth_session_id, device_name, os_version, app_version, app_build, expo_push_token, push_enabled, user_label, created_at, last_seen_at, signed_out_at, revoked_at, revoked_by";

export async function POST(request: NextRequest) {
  const auth = await requireRole(MEDIA_PORTAL_ROLES, { allowPasswordChangePending: true });
  if (!auth.ok) return auth.response;
  const inst = requireInstallation(auth.session.auth, request);
  if (!inst.ok) return inst.response;

  const body = await request.json().catch(() => null);
  const input = validateDeviceInput(body ?? {});
  if (!input.ok) return fail(400, input.error);

  const db = getAdminClient();
  if (!db) return fail(500, "Database client unavailable.");
  const userId = auth.session.user.id;

  try {
    // A push token belongs to one installation. Free it if another row holds it.
    const token = input.value.expoPushToken;
    if (token) {
      const { error: freeErr } = await db
        .from("app_devices")
        .update({ expo_push_token: null })
        .eq("expo_push_token", token)
        .or(`user_id.neq.${userId},installation_id.neq.${inst.installationId}`);
      if (freeErr) throw freeErr;
    }

    const now = new Date().toISOString();
    const row: Record<string, unknown> = {
      user_id: userId,
      installation_id: inst.installationId,
      auth_session_id: auth.session.auth.sessionId,
      app_build: auth.session.auth.appBuild,
      last_seen_at: now,
      // A new sign-in on a previously signed-out or revoked installation is allowed again.
      signed_out_at: null,
      revoked_at: null,
      revoked_by: null,
    };
    if (input.value.deviceName !== null) row.device_name = input.value.deviceName;
    if (input.value.osVersion !== null) row.os_version = input.value.osVersion;
    if (input.value.appVersion !== null) row.app_version = input.value.appVersion;
    if (input.value.expoPushToken !== undefined) row.expo_push_token = input.value.expoPushToken;
    if (input.value.pushEnabled !== undefined) row.push_enabled = input.value.pushEnabled;

    const { data, error } = await db
      .from("app_devices")
      .upsert(row, { onConflict: "user_id,installation_id" })
      .select(COLUMNS)
      .single();
    if (error) throw error;
    return ok(toDeviceDto(data as DeviceRow, inst.installationId), { status: 200 });
  } catch (err) {
    console.error("[API/app/devices] register failed:", err);
    return fail(500, "Could not register this device.");
  }
}

export async function GET(request: NextRequest) {
  const auth = await requireRole(MEDIA_PORTAL_ROLES);
  if (!auth.ok) return auth.response;

  const db = getAdminClient();
  if (!db) return fail(500, "Database client unavailable.");
  const currentId = auth.session.auth.installationId;
  void request;

  const { data, error } = await db
    .from("app_devices")
    .select(COLUMNS)
    .eq("user_id", auth.session.user.id)
    .is("signed_out_at", null)
    .is("revoked_at", null)
    .order("last_seen_at", { ascending: false })
    .limit(50);
  if (error) {
    console.error("[API/app/devices] list failed:", error);
    return fail(500, "Could not load your devices.");
  }
  return ok({ devices: ((data ?? []) as DeviceRow[]).map((d) => toDeviceDto(d, currentId)) });
}