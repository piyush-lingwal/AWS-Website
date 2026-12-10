// ============================================================
// POST /api/app/devices/current/sign-out
// ============================================================
//
// Called by the app just before it signs out locally. Marks this installation
// signed out and drops its push token so no more pushes arrive. The Supabase
// session itself is ended by the app with signOut({ scope: "local" }).
//
// Exempt from the version gate (skipAppGate): an app that is too old must be
// able to sign out. Always succeeds when the caller is authenticated, even if
// the installation was never registered.
//
// ============================================================
import { NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { MEDIA_PORTAL_ROLES } from "@/lib/auth/roles";
import { getAdminClient } from "@/lib/supabase/admin";
import { ok } from "@/lib/app/http";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const auth = await requireRole(MEDIA_PORTAL_ROLES, { allowPasswordChangePending: true, skipAppGate: true });
  if (!auth.ok) return auth.response;

  const installationId = auth.session.auth.installationId;
  void request;
  const db = getAdminClient();
  if (db && installationId) {
    const { error } = await db
      .from("app_devices")
      .update({ signed_out_at: new Date().toISOString(), expo_push_token: null })
      .eq("user_id", auth.session.user.id)
      .eq("installation_id", installationId);
    if (error) console.warn("[API/app/devices/current/sign-out] update failed:", error.message);
  }
  return ok({ signedOut: true });
}