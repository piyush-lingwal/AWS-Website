// ============================================================
// GET /api/admin/audit-logs — the activity log (SUPER ADMIN only)
// ============================================================
//
//   ?action= ?userId= ?resourceType= ?client=web|android|system ?result=SUCCESS|FAILURE
//   ?from=<date> ?to=<date> ?limit=1..100 (default 30) ?cursor=<opaque>
//
// Newest first, keyset pagination. Each entry carries a ready sentence
// (lib/audit/actions.ts describe()). Metadata itself is never returned.
//
// ============================================================
import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { SUPER_ADMIN_ONLY } from "@/lib/auth/roles";
import { getAdminClient } from "@/lib/supabase/admin";
import { decodeCursor, olderThanFilter, pageOf, parseLimit } from "@/lib/admin/cursor";
import { parseAuditQuery, toAuditEntry } from "@/lib/audit/query";
import type { ApiResponse } from "@/types/certificate";

export const dynamic = "force-dynamic";

const fail = (status: number, error: string) => NextResponse.json({ success: false, error } satisfies ApiResponse, { status });

export async function GET(request: NextRequest) {
  const auth = await requireRole(SUPER_ADMIN_ONLY);
  if (!auth.ok) return auth.response;

  const params = request.nextUrl.searchParams;
  const query = parseAuditQuery(params);
  if (!query.ok) return fail(400, query.error);
  const limit = parseLimit(params.get("limit"));
  if (limit === null) return fail(400, "limit must be a whole number from 1 to 100.");
  const cursorParam = params.get("cursor");
  const cursor = cursorParam ? decodeCursor(cursorParam) : null;
  if (cursorParam && !cursor) return fail(400, "Invalid cursor.");

  const db = getAdminClient();
  if (!db) return fail(500, "Database client unavailable.");

  const f = query.value;
  let q = db
    .from("audit_logs")
    .select("*")
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1);
  if (f.action) q = q.eq("action", f.action);
  if (f.userId) q = q.eq("user_id", f.userId);
  if (f.resourceType) q = q.eq("resource_type", f.resourceType);
  if (f.result) q = q.eq("result", f.result);
  if (f.client) q = q.eq("client", f.client);
  if (f.from) q = q.gte("created_at", f.from);
  if (f.to) q = q.lt("created_at", f.to);
  if (cursor) q = q.or(olderThanFilter(cursor, "created_at"));

  const { data, error } = await q;
  if (error) {
    console.error("[API/admin/audit-logs] list failed:", error);
    const hint = f.client && /client/i.test(error.message) ? " Apply migration 20261121000002_audit_logs_actor_and_server_only.sql." : "";
    return fail(500, `Could not load the activity log.${hint}`);
  }
  const rows = (data ?? []) as Record<string, unknown>[];
  const page = pageOf(rows, limit, (r) => ({ t: String(r.created_at), id: String(r.id) }));
  return NextResponse.json(
    { success: true, data: { entries: page.items.map(toAuditEntry), nextCursor: page.nextCursor } } satisfies ApiResponse,
    { headers: { "Cache-Control": "no-store" } }
  );
}