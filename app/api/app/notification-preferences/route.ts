// ============================================================
// /api/app/notification-preferences
//   GET  the types this user can mute, with their push setting
//   PUT  { type, pushEnabled } for one type
// ============================================================
//
// Muting stops the PUSH only. The inbox still receives the notification.
//
// ============================================================
import { NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { MEDIA_PORTAL_ROLES } from "@/lib/auth/roles";
import { getAdminClient } from "@/lib/supabase/admin";
import { fail, ok } from "@/lib/app/http";
import { isNotificationType, preferenceTypesFor } from "@/lib/notifications/catalogue";

export const dynamic = "force-dynamic";

async function load(userId: string, role: string) {
  const db = getAdminClient();
  if (!db) return { ok: false, error: "Database client unavailable." } as const;
  const { data, error } = await db.from("notification_preferences").select("type, push_enabled").eq("user_id", userId);
  if (error) return { ok: false, error: "Could not load notification settings." } as const;
  const stored = new Map((data ?? []).map((r) => [r.type as string, r.push_enabled as boolean]));
  return {
    ok: true,
    preferences: preferenceTypesFor(role).map((p) => ({ ...p, pushEnabled: stored.get(p.type) ?? true })),
  } as const;
}

export async function GET() {
  const auth = await requireRole(MEDIA_PORTAL_ROLES);
  if (!auth.ok) return auth.response;
  const result = await load(auth.session.user.id, auth.session.role);
  if (!result.ok) return fail(500, result.error);
  return ok({ preferences: result.preferences });
}

export async function PUT(request: NextRequest) {
  const auth = await requireRole(MEDIA_PORTAL_ROLES);
  if (!auth.ok) return auth.response;

  const body = (await request.json().catch(() => null)) as { type?: unknown; pushEnabled?: unknown } | null;
  if (!body || !isNotificationType(body.type) || typeof body.pushEnabled !== "boolean") {
    return fail(400, "Send { type, pushEnabled } with a known notification type.");
  }
  // A user may only set types that apply to their role.
  if (!preferenceTypesFor(auth.session.role).some((p) => p.type === body.type)) {
    return fail(400, "That notification type does not apply to your account.");
  }
  const db = getAdminClient();
  if (!db) return fail(500, "Database client unavailable.");
  const { error } = await db
    .from("notification_preferences")
    .upsert({ user_id: auth.session.user.id, type: body.type, push_enabled: body.pushEnabled, updated_at: new Date().toISOString() }, { onConflict: "user_id,type" });
  if (error) {
    console.error("[API/app/notification-preferences] save failed:", error);
    return fail(500, "Could not save the setting.");
  }
  const result = await load(auth.session.user.id, auth.session.role);
  if (!result.ok) return fail(500, result.error);
  return ok({ preferences: result.preferences });
}