// ============================================================
// POST /api/media/uploads/init   — start an upload   (media members + admins)
// ============================================================
//
// Body: { eventId, purpose?: "gallery" | "cover", target?: "s3" | "supabase", replace?: boolean, files: [{ type, size }] }
//
// `target` is admin-only: media members are pinned to MEMBER_MEDIA_TARGET and
// get 403 if they ask for another. `replace` (cover only) soft-deletes the
// event's current cover so the new one can take its place (no 409).
//
// What it does, in order:
//   1. Auth (requireRole) and body validation (lib/media/validate.ts)
//   2. The event must exist
//   3. Per-user cap on unfinished uploads
//   4. Plan server-generated ids and S3 keys (the client never picks a key)
//   5. Sign one upload link per file. S3: a presigned POST (exact key, type, size).
//      Supabase (body.target = "supabase"): a single-use signed upload URL.
//   6. Insert the `pending` rows, then return the signatures
//
// Signing happens BEFORE the insert, so a signing failure leaves no rows.
// The browser then POSTs each file straight to S3, and calls /complete.

import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/auth/require-role";
import { MEDIA_PORTAL_ROLES } from "@/lib/auth/roles";
import { recordAudit } from "@/lib/audit/record";
import { uploadTargetFor } from "@/lib/media/access";
import { releaseCoverSlot } from "@/lib/media/cover";
import { getAdminClient } from "@/lib/supabase/admin";
import { getStorage, signUpload, type SignedUpload } from "@/lib/storage/s3";
import { signSupabaseUpload } from "@/lib/storage/supabase-storage";
import { validateInitRequest } from "@/lib/media/validate";
import { planPendingRows } from "@/lib/media/plan";
import { MAX_PENDING_PER_USER, PRESIGN_TTL_SECONDS } from "@/lib/media/policy";
import type { ApiResponse } from "@/types/certificate";

const NO_STORE = { "Cache-Control": "no-store" };

function fail(error: string, status: number) {
  return NextResponse.json({ success: false, error } satisfies ApiResponse, { status });
}

export async function POST(request: NextRequest) {
  const auth = await requireRole(MEDIA_PORTAL_ROLES);
  if (!auth.ok) return auth.response;
  const userId = auth.session.user.id;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail("Invalid JSON body.", 400);
  }

  // Media members cannot choose the storage: the server pins it.
  const requestedTarget =
    typeof body === "object" && body !== null ? (body as Record<string, unknown>).target : undefined;
  const targetRule = uploadTargetFor(auth.session.role, requestedTarget);
  if (!targetRule.ok) return fail(targetRule.error, 403);
  const parsed = validateInitRequest(
    targetRule.value !== undefined && typeof body === "object" && body !== null
      ? { ...body, target: targetRule.value }
      : body
  );
  if (!parsed.ok) return fail(parsed.error, 400);
  const req = parsed.value;

  const db = getAdminClient();
  // S3 is only needed when the upload goes to S3; Supabase uses the admin client.
  const storage = req.target === "s3" ? getStorage() : null;
  if (!db || (req.target === "s3" && !storage)) return fail("Media uploads are not configured.", 500);

  // 2) The event must exist.
  const eventRes = await db.from("events").select("id").eq("id", req.eventId).maybeSingle();
  if (eventRes.error) {
    console.error("[API/media/init] Event lookup error:", eventRes.error.message);
    return fail("Failed to start the upload.", 500);
  }
  if (!eventRes.data) return fail("Event not found.", 404);

  // 3) Cap unfinished uploads (limits orphaned files from abandoned uploads).
  // Supabase has no cleanup job yet, so uploads abandoned for over a day stop counting.
  let pendingQuery = db
    .from("media_items")
    .select("id", { count: "exact", head: true })
    .eq("uploaded_by", userId)
    .eq("status", "pending");
  if (req.target === "supabase") {
    pendingQuery = pendingQuery.gte("created_at", new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());
  }
  const pending = await pendingQuery;
  if (pending.error) {
    console.error("[API/media/init] Pending count error:", pending.error.message);
    return fail("Failed to start the upload.", 500);
  }
  if ((pending.count ?? 0) + req.files.length > MAX_PENDING_PER_USER) {
    return fail("Too many unfinished uploads. Finish or wait for them to expire, then try again.", 429);
  }

  // Replacing a cover: free the slot by soft-deleting the current cover.
  if (req.purpose === "cover" && req.replace) {
    try {
      await releaseCoverSlot(db, req.eventId);
    } catch (err) {
      const reason = err instanceof Error ? err.message : "unknown";
      console.error("[API/media/init] Cover replace error:", reason);
      await recordAudit(auth.session, {
        action: "event.cover_change",
        resourceId: req.eventId,
        result: "FAILURE",
        metadata: { eventId: req.eventId, reason },
      });
      return fail("Could not replace the cover.", 500);
    }
  }
  // A cover abandoned before its upload link expired would block the event's
  // single cover slot forever. Release stale ones (conditional: pending only).
  if (req.purpose === "cover") {
    const cutoff = new Date(Date.now() - (PRESIGN_TTL_SECONDS + 60) * 1000).toISOString();
    const release = await db
      .from("media_items")
      .update({ status: "failed" })
      .eq("event_id", req.eventId)
      .eq("purpose", "cover")
      .eq("status", "pending")
      .lt("created_at", cutoff);
    if (release.error) {
      console.error("[API/media/init] Stale cover release error:", release.error.message);
      return fail("Failed to start the upload.", 500);
    }
  }

  // 4) + 5) Plan and sign.
  const planned = planPendingRows(req, userId, () => crypto.randomUUID());
  let signed: SignedUpload[];
  try {
    signed = await Promise.all(
      planned.map(({ row }) =>
        storage
          ? signUpload(storage, {
              key: row.original_key,
              mimeType: row.mime_type,
              sizeBytes: row.size_bytes,
              kind: row.kind,
            })
          : signSupabaseUpload(db, row.original_key)
      )
    );
  } catch (err) {
    console.error("[API/media/init] Signing error:", err instanceof Error ? err.message : err);
    return fail("Failed to start the upload.", 500);
  }

  // 6) Insert the pending rows.
  const insert = await db.from("media_items").insert(planned.map((p) => p.row));
  if (insert.error) {
    if (insert.error.code === "23505" && req.purpose === "cover") {
      return fail("This event already has a cover image. Remove it before uploading a new one.", 409);
    }
    if (insert.error.code === "23503") return fail("Event not found.", 404);
    console.error("[API/media/init] Insert error:", insert.error.message);
    return fail("Failed to start the upload.", 500);
  }

  const uploads = planned.map((p, i) => ({
    index: p.index,
    mediaId: p.row.id,
    url: signed[i].url,
    fields: signed[i].fields,
  }));

  return NextResponse.json(
    { success: true, data: { uploads, expiresInSeconds: PRESIGN_TTL_SECONDS } } satisfies ApiResponse,
    { headers: NO_STORE }
  );
}
