// ============================================================
// POST /api/media/uploads/complete   — finish uploads  (media members + admins)
// ============================================================
//
// Body: { mediaIds: string[] }
//
// For each id the server checks the file that really landed in S3 (size,
// Content-Type, first bytes) and only then advances the row. The browser is
// never trusted to say "it worked".
//
// Always 200 with a result per id, so one bad file does not hide the others:
//   accepted | not_uploaded | rejected | failed | not_found | error
// Safe to call again for the same ids (idempotent).

import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth/require-role";
import { recordAudit } from "@/lib/audit/record";
import { notifyEvent } from "@/lib/notifications/server";
import { MEDIA_PORTAL_ROLES } from "@/lib/auth/roles";
import { getAdminClient } from "@/lib/supabase/admin";
import { getStorage, s3Ports } from "@/lib/storage/s3";
import { supabasePorts } from "@/lib/storage/supabase-storage";
import { dbPorts } from "@/lib/media/db-ports";
import { imagePort } from "@/lib/media/image-port";
import { mapLimit } from "@/lib/media/concurrency";
import { completeUpload, type CompletionOutcome, type CompletionRow } from "@/lib/media/complete";
import { validateCompleteRequest } from "@/lib/media/validate";
import type { ApiResponse } from "@/types/certificate";

const NO_STORE = { "Cache-Control": "no-store" };

function fail(error: string, status: number) {
  return NextResponse.json({ success: false, error } satisfies ApiResponse, { status });
}

/** Photos processed at the same time within one request. */
const PROCESS_CONCURRENCY = 3;

type Result = CompletionOutcome | { mediaId: string; state: "error" };

export async function POST(request: NextRequest) {
  const auth = await requireRole(MEDIA_PORTAL_ROLES);
  if (!auth.ok) return auth.response;
  const caller = { role: auth.session.role, userId: auth.session.user.id };

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail("Invalid JSON body.", 400);
  }

  const parsed = validateCompleteRequest(body);
  if (!parsed.ok) return fail(parsed.error, 400);
  const ids = parsed.value;

  const storage = getStorage(); // null is fine when only Supabase uploads are used
  const db = getAdminClient();
  if (!db) return fail("Media uploads are not configured.", 500);

  const rowsRes = await db
    .from("media_items")
    .select("id, event_id, uploaded_by, kind, mime_type, size_bytes, original_key, status, source, purpose")
    .in("id", ids)
    .in("source", ["s3", "supabase"]) // Drive items need no completion
    .is("deleted_at", null);
  if (rowsRes.error) {
    console.error("[API/media/complete] Row lookup error:", rowsRes.error.message);
    return fail("Failed to complete the upload.", 500);
  }
  const rows = rowsRes.data as Array<CompletionRow & { source: "s3" | "supabase"; purpose: string }>;
  const byId = new Map(rows.map((r) => [r.id, r]));

  // Same pipeline for both storages: only the file operations differ.
  const common = { ...dbPorts(db), ...imagePort };
  const s3 = storage ? { ...s3Ports(storage), ...common } : null;
  const supabase = { ...supabasePorts(db), ...common };

  // A few at a time: decoding a large photo needs real memory.
  const results: Result[] = await mapLimit(
    ids,
    PROCESS_CONCURRENCY,
    async (id): Promise<Result> => {
      try {
        const row = byId.get(id);
        const ports = row?.source === "supabase" ? supabase : s3;
        if (row && !ports) throw new Error("S3 is not configured for an S3 upload.");
        return await completeUpload(id, row, caller, ports ?? supabase);
      } catch (err) {
        // Log details server-side; the client only learns "error" for this file.
        console.error("[API/media/complete] Item error:", id, err instanceof Error ? err.message : err);
        return { mediaId: id, state: "error" };
      }
    }
  );

  // Every file failed unexpectedly: almost certainly configuration (IAM, env).
  if (results.every((r) => r.state === "error")) {
    return fail("Failed to complete the upload.", 500);
  }

  // Images and videos can go live here, so refresh the cached public gallery.
  const accepted = results.filter((r) => r.state === "accepted").length;
  if (accepted > 0) {
    revalidatePath("/gallery", "layout");
    // Upload is audited here, once it is accepted (uploads/init only plans it).
    await recordAudit(auth.session, {
      action: "media.upload_complete",
      metadata: { count: accepted, requested: ids.length },
    });
    // A new cover changes the public site, so audit it and refresh the cached pages.
    const covers = results.filter(
      (r) => r.state === "accepted" && byId.get(r.mediaId)?.purpose === "cover"
    );
    if (covers.length > 0) {
      const coverEventIds = [...new Set(covers.map((r) => byId.get(r.mediaId)?.event_id).filter((v): v is string => !!v))];
      const coverNames = new Map<string, string>();
      if (coverEventIds.length > 0) {
        const { data: evs } = await db.from("events").select("id, name").in("id", coverEventIds);
        for (const e of evs ?? []) coverNames.set(e.id as string, e.name as string);
      }
      for (const r of covers) {
        const row = byId.get(r.mediaId);
        if (!row) continue;
        await recordAudit(auth.session, {
          action: "event.cover_change",
          resourceId: row.event_id,
          result: "SUCCESS",
          metadata: { eventName: coverNames.get(row.event_id), mediaId: row.id, source: row.source },
        });
      }
      revalidatePath("/");
      revalidatePath("/events");
    }
    // Tell the admins (grouped per event and uploader for 10 minutes) when a media
    // team member uploaded. Admins who upload themselves do not notify each other.
    if (auth.session.role === "media_manager") {
      const perEvent = new Map<string, number>();
      for (const r of results) {
        if (r.state !== "accepted") continue;
        const eventId = byId.get(r.mediaId)?.event_id;
        if (eventId) perEvent.set(eventId, (perEvent.get(eventId) ?? 0) + 1);
      }
      const eventIds = [...perEvent.keys()].slice(0, 5);
      const names = new Map<string, string>();
      if (eventIds.length > 0) {
        const { data: evs } = await db.from("events").select("id, name").in("id", eventIds);
        for (const e of evs ?? []) names.set(e.id as string, e.name as string);
      }
      for (const eventId of eventIds) {
        await notifyEvent({
          type: "media_uploaded",
          actorId: auth.session.user.id,
          params: { uploader: auth.session.displayName ?? "A media member", eventName: names.get(eventId) ?? "an event" },
          groupScope: `${eventId}:${auth.session.user.id}`,
          increment: perEvent.get(eventId) ?? 1,
        });
      }
    }
  }

  return NextResponse.json(
    { success: true, data: { results } } satisfies ApiResponse,
    { headers: NO_STORE }
  );
}
