// ============================================================
// Who may act on an upload — PURE
// ============================================================
//
// Dashboard admins (super_admin, admin) may manage any upload.
// Media members (media_manager) may manage ONLY the uploads they created.
// A row whose uploader account was deleted (uploaded_by = NULL) is
// manageable by admins only.
// ============================================================

import type { PortalRole, Validation } from "../auth/roles.ts";
import { MEMBER_MEDIA_TARGET, type MediaTarget } from "./policy.ts";

/**
 * Which storage an upload must use. Admins pick freely (undefined = keep what
 * they asked for). Media members are pinned to MEMBER_MEDIA_TARGET.
 */
export function uploadTargetFor(
  role: PortalRole,
  requested: unknown
): Validation<MediaTarget | undefined> {
  if (role !== "media_manager") return { ok: true, value: undefined };
  if (requested === undefined || requested === MEMBER_MEDIA_TARGET) {
    return { ok: true, value: MEMBER_MEDIA_TARGET };
  }
  return { ok: false, error: "Media members cannot choose where files are stored." };
}

/** Every portal role may replace an event's cover. */
export function canChangeEventCover(role: PortalRole): boolean {
  return role === "super_admin" || role === "admin" || role === "media_manager";
}

/** True for roles that may manage everyone's uploads, not just their own. */
export function canManageAllUploads(role: PortalRole): boolean {
  return role === "super_admin" || role === "admin";
}

export function canManageUpload(
  role: PortalRole,
  userId: string,
  uploadedBy: string | null
): boolean {
  if (canManageAllUploads(role)) return true;
  if (role === "media_manager") return uploadedBy !== null && uploadedBy === userId;
  return false;
}
