// ============================================================
// POST /api/app/devices/[id]/revoke — remote sign-out of one device
// ============================================================
//
// The owner may revoke their own device; a super admin may revoke any.
// Primary mechanism: public.revoke_auth_session() deletes the auth session, so
// the device's access token stops validating. If that function is missing or
// fails, the row is still marked revoked and the guard rejects that session
// (lib/app/gate.ts); the response then says `degraded: true`.
//
// ============================================================
import { NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { MEDIA_PORTAL_ROLES, isUuid } from "@/lib/auth/roles";
import { getAdminClient } from "@/lib/supabase/admin";
import { fail, ok } from "@/lib/app/http";
import { canRevokeDevice } from "@/lib/app/devices";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireRole(MEDIA_PORTAL_ROLES);
  if (!auth.ok) return auth.response;

  const { id } = await params;
  if (!isUuid(id)) return fail(400, "Invalid device id.");
  void request;

  const db = getAdminClient();
  if (!db) return fail(500, "Database client unavailable.");

  const { data: device, error: lookupErr } = await db
    .from("app_devices")
    .select("id, user_id, auth_session_id, revoked_at")
    .eq("id", id)
    .maybeSingle();
  if (lookupErr) {
    console.error("[API/app/devices/revoke] lookup failed:", lookupErr);
    return fail(500, "Could not look up the device.");
  }
  // Same answer for "missing" and "not yours", so ids cannot be probed.
  if (!device || !canRevokeDevice({ id: auth.session.user.id, role: auth.session.role }, device)) {
    return fail(404, "Device not found.");
  }

  let degraded = false;
  if (device.auth_session_id) {
    const { error: rpcErr } = await db.rpc("revoke_auth_session", {
      p_session_id: device.auth_session_id,
      p_user_id: device.user_id,
    });
    if (rpcErr) {
      degraded = true;
      console.error("[API/app/devices/revoke] revoke_auth_session failed (falling back to revoked marker):", rpcErr.message);
    }
  }

  const now = new Date().toISOString();
  const { error: markErr } = await db
    .from("app_devices")
    .update({ revoked_at: now, revoked_by: auth.session.user.id, signed_out_at: now, expo_push_token: null })
    .eq("id", id);
  if (markErr) {
    console.error("[API/app/devices/revoke] marking failed:", markErr);
    return fail(500, "Could not revoke the device.");
  }
  return ok({ revoked: true, degraded });
}