// ============================================================
// /api/media/events/[eventId]/items
//   GET     any portal role   one page of the event's items (?limit=1..100, ?cursor=)
//   DELETE  SUPER ADMIN       remove ALL media of an event
// ============================================================
//
// DELETE
// SUPER ADMIN ONLY (checked here, not just hidden in the UI). Soft-deletes
// every item of the event, whoever uploaded it. See lib/media/bulk-delete.ts.
import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth/require-role";
import { recordAudit } from "@/lib/audit/record";
import { MEDIA_PORTAL_ROLES, SUPER_ADMIN_ONLY, isUuid } from "@/lib/auth/roles";
import { getAdminClient } from "@/lib/supabase/admin";
import { deleteAllEventMedia } from "@/lib/media/bulk-delete";
import { listEventItems } from "@/lib/media/portal-data";
import { parseLimit } from "@/lib/admin/cursor";
import { removeSupabaseFiles } from "@/lib/storage/supabase-storage";
import type { ApiResponse } from "@/types/certificate";

const NO_STORE = { "Cache-Control": "no-store" };

function fail(error: string, status: number) {
  return NextResponse.json({ success: false, error } satisfies ApiResponse, { status });
}

export async function GET(request: NextRequest, context: { params: Promise<{ eventId: string }> }) {
  const auth = await requireRole(MEDIA_PORTAL_ROLES);
  if (!auth.ok) return auth.response;

  const { eventId } = await context.params;
  if (!isUuid(eventId)) return fail("Invalid event id.", 400);
  const limit = parseLimit(request.nextUrl.searchParams.get("limit"));
  if (limit === null) return fail("limit must be a whole number from 1 to 100.", 400);

  const db = getAdminClient();
  if (!db) return fail("Database not configured.", 500);

  const result = await listEventItems(
    db,
    eventId,
    { userId: auth.session.user.id, role: auth.session.role },
    { limit, cursor: request.nextUrl.searchParams.get("cursor") }
  );
  if (!result.ok) return fail(result.error, result.status);
  return NextResponse.json({ success: true, data: result.page } satisfies ApiResponse, { headers: NO_STORE });
}

export async function DELETE(_request: NextRequest, context: { params: Promise<{ eventId: string }> }) {
  const auth = await requireRole(SUPER_ADMIN_ONLY);
  if (!auth.ok) return auth.response;

  const { eventId } = await context.params;
  if (!isUuid(eventId)) return fail("Invalid event id.", 400);

  const db = getAdminClient();
  if (!db) return fail("Database not configured.", 500);

  const result = await deleteAllEventMedia(db, eventId, (row) => removeSupabaseFiles(db, row));
  if (!result.ok) return fail("Failed to delete the event's media.", 500);

  // "layout" also covers every page under /gallery (including /gallery/[eventId]).
  revalidatePath("/gallery", "layout");
  await recordAudit(auth.session, {
    action: "media.items_clear",
    resourceId: eventId.toLowerCase(),
    metadata: { count: result.removed, eventId: eventId.toLowerCase() },
  });
  return NextResponse.json({ success: true, data: { removed: result.removed } } satisfies ApiResponse, { headers: NO_STORE });
}
