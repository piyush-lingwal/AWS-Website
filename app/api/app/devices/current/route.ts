// ============================================================
// GET /api/app/devices/current — this installation's registration
// ============================================================
//
// 404 device_not_registered tells the app to POST /api/app/devices again.
// Touches last_seen_at. A revoked session never gets here (the guard rejects it).
//
// ============================================================
import { NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { MEDIA_PORTAL_ROLES } from "@/lib/auth/roles";
import { getAdminClient } from "@/lib/supabase/admin";
import { fail, ok, requireInstallation } from "@/lib/app/http";
import { toDeviceDto, type DeviceRow } from "@/lib/app/devices";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const auth = await requireRole(MEDIA_PORTAL_ROLES, { allowPasswordChangePending: true });
  if (!auth.ok) return auth.response;
  const inst = requireInstallation(auth.session.auth, request);
  if (!inst.ok) return inst.response;

  const db = getAdminClient();
  if (!db) return fail(500, "Database client unavailable.");

  const { data, error } = await db
    .from("app_devices")
    .update({ last_seen_at: new Date().toISOString(), app_build: auth.session.auth.appBuild })
    .eq("user_id", auth.session.user.id)
    .eq("installation_id", inst.installationId)
    .is("revoked_at", null)
    .select(
      "id, user_id, installation_id, auth_session_id, device_name, os_version, app_version, app_build, expo_push_token, push_enabled, user_label, created_at, last_seen_at, signed_out_at, revoked_at, revoked_by"
    )
    .maybeSingle();
  if (error) {
    console.error("[API/app/devices/current] failed:", error);
    return fail(500, "Could not load this device.");
  }
  if (!data) return fail(404, "This device is not registered.", "device_not_registered");
  return ok(toDeviceDto(data as DeviceRow, inst.installationId));
}