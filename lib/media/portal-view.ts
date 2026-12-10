// ============================================================
// Media portal rows -> JSON for the Android app — PURE logic
// ============================================================
//
// The web portal builds the same view in app/(light)/media/(portal)/events/[eventId]/page.tsx.
// This module owns the mapping for the JSON API (GET /api/media/events and
// /api/media/events/[eventId]/items). It never exposes uploaded_by, keys or the
// original file path: only ready-to-use public URLs, and `mine` / `canManage`
// flags worked out for the caller.
//
// Drive thumbnails must be loaded WITHOUT a Referer header (the web uses
// referrerPolicy="no-referrer"); a native image view sends none, so nothing
// special is needed in the app.
//
// Tested by tests/media/portal-view.test.ts.
//
// ============================================================
import { canManageAllUploads } from "./access.ts";
import { toPublicView } from "./public-view.ts";
import type { PortalRole } from "../auth/roles.ts";
import type { MediaItemRow, PublicMediaItem } from "./types.ts";

export const PORTAL_ITEM_COLUMNS =
  "id, event_id, uploaded_by, kind, purpose, status, size_bytes, caption, source, created_at, width, height, duration_s, drive_file_id, web_key, thumb_key, poster_key";

export type PortalItemRow = Pick<
  MediaItemRow,
  | "id"
  | "event_id"
  | "uploaded_by"
  | "kind"
  | "purpose"
  | "status"
  | "size_bytes"
  | "caption"
  | "source"
  | "created_at"
  | "width"
  | "height"
  | "duration_s"
  | "drive_file_id"
  | "web_key"
  | "thumb_key"
  | "poster_key"
>;

export interface PortalItemContext {
  cdnBase: string | null;
  supabaseBase: string | null;
  userId: string;
  role: PortalRole;
}

export interface PortalMediaItem {
  id: string;
  kind: "image" | "video";
  purpose: "cover" | "gallery";
  status: string;
  source: "s3" | "drive" | "supabase";
  caption: string | null;
  sizeBytes: number | null;
  width: number | null;
  height: number | null;
  durationS: number | null;
  createdAt: string;
  mine: boolean;
  canManage: boolean;
  /** Grid thumbnail; null while the file is still processing. */
  thumbUrl: string | null;
  /** Full-size image or playable file. */
  url: string | null;
  posterUrl: string | null;
  /** Google Drive player page for a Drive video. */
  embedUrl: string | null;
}

export function toPortalItem(row: PortalItemRow, ctx: PortalItemContext): PortalMediaItem {
  const mine = row.uploaded_by !== null && row.uploaded_by === ctx.userId;
  // A malformed key must never break the whole list: that item just has no URLs.
  let view: ReturnType<typeof toPublicView> = null;
  try {
    view = toPublicView(row as unknown as PublicMediaItem, ctx.cdnBase, ctx.supabaseBase);
  } catch (err) {
    console.error("[media/portal-view] could not build URLs for", row.id, err instanceof Error ? err.message : err);
  }
  return {
    id: row.id,
    kind: row.kind,
    purpose: row.purpose,
    status: row.status,
    source: row.source === "drive" ? "drive" : row.source === "supabase" ? "supabase" : "s3",
    caption: row.caption ?? null,
    sizeBytes: row.size_bytes === null || row.size_bytes === undefined ? null : Number(row.size_bytes),
    width: row.width ?? null,
    height: row.height ?? null,
    durationS: row.duration_s ?? null,
    createdAt: row.created_at,
    mine,
    canManage: canManageAllUploads(ctx.role) || mine,
    thumbUrl: view?.thumbUrl ?? null,
    url: view?.url ?? null,
    posterUrl: view?.posterUrl ?? null,
    embedUrl: view?.embedUrl ?? null,
  };
}

export interface PortalEvent {
  id: string;
  name: string;
  eventDate: string | null;
  coverUrl: string | null;
}

export function toPortalEvent(
  row: { id: string; name: string; event_date: string | null },
  cover: { url: string | null } | undefined
): PortalEvent {
  return { id: row.id, name: row.name, eventDate: row.event_date ?? null, coverUrl: cover?.url ?? null };
}