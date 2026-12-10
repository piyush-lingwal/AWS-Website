// ============================================================
// GET /api/admin/devices — every registered app device (super admin)
// ============================================================
import { requireRole } from "@/lib/auth/require-role";
import { SUPER_ADMIN_ONLY } from "@/lib/auth/roles";
import { getAdminClient } from "@/lib/supabase/admin";
import { fail, ok } from "@/lib/app/http";
import { toDeviceDto, type DeviceRow } from "@/lib/app/devices";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireRole(SUPER_ADMIN_ONLY);
  if (!auth.ok) return auth.response;

  const db = getAdminClient();
  if (!db) return fail(500, "Database client unavailable.");

  const { data, error } = await db
    .from("app_devices")
    .select(
      "id, user_id, installation_id, auth_session_id, device_name, os_version, app_version, app_build, expo_push_token, push_enabled, user_label, created_at, last_seen_at, signed_out_at, revoked_at, revoked_by"
    )
    .is("signed_out_at", null)
    .is("revoked_at", null)
    .order("last_seen_at", { ascending: false })
    .limit(200);
  if (error) {
    console.error("[API/admin/devices] list failed:", error);
    return fail(500, "Could not load devices.");
  }
  const rows = (data ?? []) as DeviceRow[];

  // Owner e-mail for each distinct user (one auth lookup per user, at most 50).
  const owners = new Map<string, string | null>();
  for (const id of [...new Set(rows.map((r) => r.user_id))].slice(0, 50)) {
    const { data: u } = await db.auth.admin.getUserById(id);
    owners.set(id, u?.user?.email ?? null);
  }
  return ok({
    devices: rows.map((r) => ({ ...toDeviceDto(r, auth.session.auth.installationId), ownerId: r.user_id, ownerEmail: owners.get(r.user_id) ?? null })),
  });
}