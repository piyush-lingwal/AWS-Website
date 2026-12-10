// ============================================================
// GET /api/admin/applications — registration applications (any admin)
// ============================================================
//
//   ?q=<name, e-mail, roll no, course, wing>   ?status=new|shortlisted|accepted|rejected|all
//   ?wing=<exact wing>   ?limit=1..100 (default 30)   ?cursor=<opaque>
//
// Newest first. The list never contains resume links; open one application
// (GET /api/admin/applications/[id]) to get a 10-minute link.
//
// ============================================================
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth/require-admin";
import { getAdminClient } from "@/lib/supabase/admin";
import { decodeCursor, olderThanFilter, pageOf, parseLimit } from "@/lib/admin/cursor";
import { parseListQuery, rowToApplication } from "@/lib/applications/types";
import type { ApiResponse } from "@/types/certificate";

export const dynamic = "force-dynamic";

const fail = (status: number, error: string) => NextResponse.json({ success: false, error } satisfies ApiResponse, { status });

export async function GET(request: NextRequest) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;

  const params = request.nextUrl.searchParams;
  const query = parseListQuery(params);
  if (!query.ok) return fail(400, query.error);
  const limit = parseLimit(params.get("limit"));
  if (limit === null) return fail(400, "limit must be a whole number from 1 to 100.");
  const cursorParam = params.get("cursor");
  const cursor = cursorParam ? decodeCursor(cursorParam) : null;
  if (cursorParam && !cursor) return fail(400, "Invalid cursor.");

  const db = getAdminClient();
  if (!db) return fail(500, "Database client unavailable.");

  let q = db
    .from("sbg_applications")
    .select("*")
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1);
  if (query.value.status) q = q.eq("review_status", query.value.status);
  if (query.value.wing) q = q.eq("wing", query.value.wing);
  if (query.value.q) {
    const like = `%${query.value.q}%`;
    q = q.or(["full_name", "email", "roll_number", "course", "wing"].map((c) => `${c}.ilike.${like}`).join(","));
  }
  if (cursor) q = q.or(olderThanFilter(cursor, "created_at"));

  const { data, error } = await q;
  if (error) {
    console.error("[API/admin/applications] list failed:", error);
    const hint = /created_at|review_status/i.test(error.message) ? " Apply migration 20261122000004_sbg_applications.sql." : "";
    return fail(500, `Could not load applications.${hint}`);
  }
  const rows = (data ?? []) as Record<string, unknown>[];
  const page = pageOf(rows, limit, (r) => ({ t: String(r.created_at), id: String(r.id) }));
  return NextResponse.json(
    { success: true, data: { applications: page.items.map(rowToApplication), nextCursor: page.nextCursor } } satisfies ApiResponse,
    { headers: { "Cache-Control": "no-store" } }
  );
}