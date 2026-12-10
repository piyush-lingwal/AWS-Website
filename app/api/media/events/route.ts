// ============================================================
// GET /api/media/events — events for the media library (all portal roles)
// ============================================================
//
// Same list as the web media portal home: every event, newest first, with its
// cover thumbnail when one exists.
//
// ============================================================
import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { MEDIA_PORTAL_ROLES } from "@/lib/auth/roles";
import { getAdminClient } from "@/lib/supabase/admin";
import { listPortalEvents } from "@/lib/media/portal-data";
import type { ApiResponse } from "@/types/certificate";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET() {
  const auth = await requireRole(MEDIA_PORTAL_ROLES);
  if (!auth.ok) return auth.response;

  const db = getAdminClient();
  if (!db) return NextResponse.json({ success: false, error: "Database not configured." } satisfies ApiResponse, { status: 500 });

  const result = await listPortalEvents(db);
  if (!result.ok) return NextResponse.json({ success: false, error: "Could not load events." } satisfies ApiResponse, { status: 500 });
  return NextResponse.json({ success: true, data: { events: result.events } } satisfies ApiResponse, { headers: NO_STORE });
}