// ============================================================
// /api/admin/applications/delete-all — "Delete all registrations"
// ============================================================
//
//   GET   SUPER ADMIN   { count }   how many applications would be deleted
//   POST  SUPER ADMIN   { confirm: "DELETE" }   deletes every application
//                       (join-SBG sign-ups) and its resume file
//
// Same rules as the single delete (/api/admin/applications/[id]): resume
// files go first, and if one cannot be removed nothing is deleted. The
// applications table has no other tables pointing at it. Event attendance
// ("registrations" in /api/admin/bulk-delete) is a different thing and is
// not touched.
// ============================================================
import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { SUPER_ADMIN_ONLY } from "@/lib/auth/roles";
import { recordAudit } from "@/lib/audit/record";
import { BULK_DELETE_CONFIRMATION } from "@/lib/admin/bulk-delete";
import { getAdminClient } from "@/lib/supabase/admin";
import { resumePathOf } from "@/lib/applications/types";
import type { ApiResponse } from "@/types/certificate";
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };
const PAGE = 1000;
const REMOVE_CHUNK = 100;
const fail = (status: number, error: string) => NextResponse.json({ success: false, error } satisfies ApiResponse, { status, headers: NO_STORE });
export async function GET() {
  const auth = await requireRole(SUPER_ADMIN_ONLY);
  if (!auth.ok) return auth.response;
  const db = getAdminClient();
  if (!db) return fail(500, "Database client unavailable.");
  const { count, error } = await db.from("sbg_applications").select("id", { count: "exact", head: true });
  if (error) {
    console.error("[API/admin/applications/delete-all] count failed:", error);
    return fail(500, "Could not count the registrations.");
  }
  return NextResponse.json({ success: true, data: { count: count ?? 0 } } satisfies ApiResponse, { headers: NO_STORE });
}
export async function POST(request: NextRequest) {
  const auth = await requireRole(SUPER_ADMIN_ONLY);
  if (!auth.ok) return auth.response;
  const body = (await request.json().catch(() => null)) as { confirm?: unknown } | null;
  if (!body || body.confirm !== BULK_DELETE_CONFIRMATION) return fail(400, `Type ${BULK_DELETE_CONFIRMATION} to confirm.`);
  const db = getAdminClient();
  if (!db) return fail(500, "Database client unavailable.");
  try {
    const paths: string[] = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await db.from("sbg_applications").select("*").order("id").range(from, from + PAGE - 1);
      if (error) throw new Error(error.message);
      const rows = (data ?? []) as Record<string, unknown>[];
      for (const row of rows) {
        const path = resumePathOf(row);
        if (path) paths.push(path);
      }
      if (rows.length < PAGE) break;
    }
    // Resume files first: if one cannot be removed, no row is deleted.
    for (let i = 0; i < paths.length; i += REMOVE_CHUNK) {
      const removed = await db.storage.from("resumes").remove(paths.slice(i, i + REMOVE_CHUNK));
      if (removed.error) throw new Error(`resume removal: ${removed.error.message}`);
    }
    const { error: deleteError, count } = await db.from("sbg_applications").delete({ count: "exact" }).not("id", "is", null);
    if (deleteError) throw new Error(deleteError.message);
    await recordAudit(auth.session, { action: "application.delete_all", metadata: { count: count ?? 0, resumes: paths.length } });
    return NextResponse.json({ success: true, data: { deleted: count ?? 0 } } satisfies ApiResponse, { headers: NO_STORE });
  } catch (err) {
    console.error("[API/admin/applications/delete-all] Failed:", err instanceof Error ? err.message : err);
    await recordAudit(auth.session, { action: "application.delete_all", result: "FAILURE" });
    return fail(500, "Delete failed. Some registrations may already be gone; refresh and try again.");
  }
}
