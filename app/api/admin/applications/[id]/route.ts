// ============================================================
// /api/admin/applications/[id]
//   GET     any admin     one application + a 10-minute resume link
//   PATCH   any admin     { reviewStatus?, reviewNote? }  (who and when are recorded)
//   DELETE  SUPER ADMIN   removes the resume file first, then the row
// ============================================================
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth/require-admin";
import { requireRole } from "@/lib/auth/require-role";
import { SUPER_ADMIN_ONLY } from "@/lib/auth/roles";
import { recordAudit } from "@/lib/audit/record";
import { actorLabel, notifyEvent } from "@/lib/notifications/server";
import { getAdminClient } from "@/lib/supabase/admin";
import {
  RESUME_LINK_SECONDS,
  isApplicationId,
  resumePathOf,
  rowToApplication,
  validateReviewPatch,
} from "@/lib/applications/types";
import type { ApiResponse } from "@/types/certificate";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
const fail = (status: number, error: string, code?: string) => {
  const body: ApiResponse & { code?: string } = code ? { success: false, error, code } : { success: false, error };
  return NextResponse.json(body, { status, headers: NO_STORE });
};

type Ctx = { params: Promise<{ id: string }> };
type Db = NonNullable<ReturnType<typeof getAdminClient>>;

async function loadRow(db: Db, id: string) {
  return db.from("sbg_applications").select("*").eq("id", id).maybeSingle();
}

/** Display name or e-mail of the reviewer, for "reviewed by". Best effort. */
async function reviewerLabel(db: Db, userId: string | null): Promise<string | null> {
  if (!userId) return null;
  try {
    const { data } = await db.auth.admin.getUserById(userId);
    const u = data?.user;
    const name = u?.user_metadata?.display_name;
    return (typeof name === "string" && name.trim()) || u?.email || null;
  } catch {
    return null;
  }
}

export async function GET(_request: NextRequest, { params }: Ctx) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!isApplicationId(id)) return fail(400, "Invalid application id.");

  const db = getAdminClient();
  if (!db) return fail(500, "Database client unavailable.");
  const { data, error } = await loadRow(db, id);
  if (error) {
    console.error("[API/admin/applications] load failed:", error);
    return fail(500, "Could not load the application.");
  }
  if (!data) return fail(404, "Application not found.");
  const row = data as Record<string, unknown>;
  const application = rowToApplication(row);

  let resume: { available: boolean; url: string | null; expiresAt: string | null; error?: string } = { available: false, url: null, expiresAt: null };
  const path = resumePathOf(row);
  if (path) {
    const signed = await db.storage.from("resumes").createSignedUrl(path, RESUME_LINK_SECONDS);
    if (signed.error || !signed.data?.signedUrl) {
      console.error("[API/admin/applications] resume link failed:", signed.error?.message);
      resume = { available: true, url: null, expiresAt: null, error: "Could not create the resume link. Try again." };
    } else {
      resume = { available: true, url: signed.data.signedUrl, expiresAt: new Date(Date.now() + RESUME_LINK_SECONDS * 1000).toISOString() };
    }
  }
  const reviewedByLabel = await reviewerLabel(db, application.reviewedBy);
  return NextResponse.json({ success: true, data: { application, reviewedByLabel, resume } } satisfies ApiResponse, { headers: NO_STORE });
}

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!isApplicationId(id)) return fail(400, "Invalid application id.");

  const patch = validateReviewPatch(await request.json().catch(() => null));
  if (!patch.ok) return fail(400, patch.error);

  const db = getAdminClient();
  if (!db) return fail(500, "Database client unavailable.");

  const update: Record<string, unknown> = {
    reviewed_by: auth.session.user.id,
    reviewed_at: new Date().toISOString(),
  };
  if (patch.value.reviewStatus !== undefined) update.review_status = patch.value.reviewStatus;
  if (patch.value.reviewNote !== undefined) update.review_note = patch.value.reviewNote === "" ? null : patch.value.reviewNote;

  const { data, error } = await db.from("sbg_applications").update(update).eq("id", id).select("*").maybeSingle();
  if (error) {
    console.error("[API/admin/applications] review failed:", error);
    const hint = /review_|reviewed_/i.test(error.message) ? " Apply migration 20261122000004_sbg_applications.sql." : "";
    return fail(500, `Could not save the review.${hint}`);
  }
  if (!data) return fail(404, "Application not found.");

  const application = rowToApplication(data as Record<string, unknown>);
  await recordAudit(auth.session, {
    action: "application.review",
    resourceId: id,
    metadata: { name: application.fullName, reviewStatus: patch.value.reviewStatus, noteChanged: patch.value.reviewNote !== undefined },
  });
  return NextResponse.json(
    { success: true, data: { application, reviewedByLabel: await reviewerLabel(db, application.reviewedBy) } } satisfies ApiResponse,
    { headers: NO_STORE }
  );
}

export async function DELETE(_request: NextRequest, { params }: Ctx) {
  const auth = await requireRole(SUPER_ADMIN_ONLY);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!isApplicationId(id)) return fail(400, "Invalid application id.");

  const db = getAdminClient();
  if (!db) return fail(500, "Database client unavailable.");
  const { data, error } = await loadRow(db, id);
  if (error) {
    console.error("[API/admin/applications] load before delete failed:", error);
    return fail(500, "Could not load the application.");
  }
  if (!data) return fail(404, "Application not found.");
  const row = data as Record<string, unknown>;
  const name = rowToApplication(row).fullName;

  // Resume first: if the file cannot be removed the row stays, so nothing is orphaned.
  const path = resumePathOf(row);
  if (path) {
    const removed = await db.storage.from("resumes").remove([path]);
    if (removed.error) {
      console.error("[API/admin/applications] resume removal failed:", removed.error.message);
      return fail(502, "Could not remove the resume file, so the application was not deleted. Try again.", "resume_delete_failed");
    }
  }
  const { error: deleteError } = await db.from("sbg_applications").delete().eq("id", id);
  if (deleteError) {
    console.error("[API/admin/applications] delete failed:", deleteError);
    return fail(500, "Could not delete the application.");
  }

  await recordAudit(auth.session, { action: "application.delete", resourceId: id, metadata: { name } });
  await notifyEvent({
    type: "application_deleted",
    actorId: auth.session.user.id,
    params: { actor: actorLabel(auth.session), name },
  });
  return NextResponse.json({ success: true, data: { id } } satisfies ApiResponse, { headers: NO_STORE });
}