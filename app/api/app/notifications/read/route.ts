// ============================================================
// POST /api/app/notifications/read
// ============================================================
//
//   { "ids": ["<uuid>", ...] }   mark those rows read (max 100)
//   { "all": true }              mark every unread row read
//
// Only the caller's own rows are touched.
//
// ============================================================
import { NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { MEDIA_PORTAL_ROLES, isUuid } from "@/lib/auth/roles";
import { getAdminClient } from "@/lib/supabase/admin";
import { fail, ok } from "@/lib/app/http";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const auth = await requireRole(MEDIA_PORTAL_ROLES);
  if (!auth.ok) return auth.response;

  const body = (await request.json().catch(() => null)) as { ids?: unknown; all?: unknown } | null;
  if (!body || typeof body !== "object") return fail(400, "Invalid request body.");

  const db = getAdminClient();
  if (!db) return fail(500, "Database client unavailable.");
  const now = new Date().toISOString();
  let query = db.from("notifications").update({ read_at: now }, { count: "exact" }).eq("recipient_id", auth.session.user.id).is("read_at", null);

  if (body.all === true) {
    // every unread row of this user
  } else if (Array.isArray(body.ids) && body.ids.length > 0 && body.ids.length <= 100 && body.ids.every((id) => typeof id === "string" && isUuid(id))) {
    query = query.in("id", body.ids as string[]);
  } else {
    return fail(400, "Send { ids: [up to 100 ids] } or { all: true }.");
  }

  const { count, error } = await query;
  if (error) {
    console.error("[API/app/notifications/read] failed:", error);
    return fail(500, "Could not mark notifications as read.");
  }
  return ok({ updated: count ?? 0 });
}