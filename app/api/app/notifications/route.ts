// ============================================================
// GET /api/app/notifications — the signed-in user's inbox
// ============================================================
//
//   ?limit=1..100 (default 30)   ?cursor=<opaque>   ?unreadOnly=1
//
// Newest activity first (grouped rows move up when they grow). Also returns
// the unread count for the bell badge. Each user sees only their own rows.
//
// ============================================================
import { NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { MEDIA_PORTAL_ROLES } from "@/lib/auth/roles";
import { getAdminClient } from "@/lib/supabase/admin";
import { fail, ok } from "@/lib/app/http";
import { decodeCursor, olderThanFilter, pageOf, parseLimit } from "@/lib/admin/cursor";

export const dynamic = "force-dynamic";

interface Row {
  id: string;
  type: string;
  title: string;
  body: string;
  link: string | null;
  group_count: number;
  read_at: string | null;
  created_at: string;
  updated_at: string;
}

export async function GET(request: NextRequest) {
  const auth = await requireRole(MEDIA_PORTAL_ROLES);
  if (!auth.ok) return auth.response;

  const params = request.nextUrl.searchParams;
  const limit = parseLimit(params.get("limit"));
  if (limit === null) return fail(400, "limit must be a whole number from 1 to 100.");
  const cursorParam = params.get("cursor");
  const cursor = cursorParam ? decodeCursor(cursorParam) : null;
  if (cursorParam && !cursor) return fail(400, "Invalid cursor.");

  const db = getAdminClient();
  if (!db) return fail(500, "Database client unavailable.");
  const userId = auth.session.user.id;

  let query = db
    .from("notifications")
    .select("id, type, title, body, link, group_count, read_at, created_at, updated_at")
    .eq("recipient_id", userId)
    .order("updated_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1);
  if (params.get("unreadOnly") === "1") query = query.is("read_at", null);
  if (cursor) query = query.or(olderThanFilter(cursor, "updated_at"));

  const [list, unread] = await Promise.all([
    query,
    db.from("notifications").select("id", { count: "exact", head: true }).eq("recipient_id", userId).is("read_at", null),
  ]);
  if (list.error) {
    console.error("[API/app/notifications] list failed:", list.error);
    return fail(500, "Could not load notifications.");
  }
  const page = pageOf((list.data ?? []) as Row[], limit, (r) => ({ t: r.updated_at, id: r.id }));
  return ok({
    notifications: page.items.map((r) => ({
      id: r.id,
      type: r.type,
      title: r.title,
      body: r.body,
      link: r.link,
      count: r.group_count,
      read: !!r.read_at,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    })),
    nextCursor: page.nextCursor,
    unreadCount: unread.error ? 0 : (unread.count ?? 0),
  });
}