// ============================================================
// Media portal data for the JSON API (server only)
// ============================================================
//
// What app/(light)/media/(portal)/page.tsx and .../events/[eventId]/page.tsx read
// from the database, as functions the API routes can share. Pure mapping lives
// in portal-view.ts.
//
// ============================================================
import type { SupabaseClient } from "@supabase/supabase-js";
import { getStorage } from "@/lib/storage/s3";
import type { PortalRole } from "@/lib/auth/roles";
import { canManageAllUploads } from "./access";
import { getEventCoverSlots } from "./admin-data";
import {
  PORTAL_ITEM_COLUMNS,
  toPortalEvent,
  toPortalItem,
  type PortalEvent,
  type PortalItemRow,
  type PortalMediaItem,
} from "./portal-view";
import { decodeCursor, olderThanFilter, pageOf } from "../admin/cursor";

function supabaseBase(): string | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim().replace(/\/+$/, "");
  return url && /^https:\/\//.test(url) ? url : null;
}

/** Events newest first (undated first), each with its cover thumbnail when it has one. */
export async function listPortalEvents(db: SupabaseClient): Promise<{ ok: true; events: PortalEvent[] } | { ok: false }> {
  const { data, error } = await db.from("events").select("id, name, event_date").order("event_date", { ascending: false, nullsFirst: true });
  if (error) {
    console.error("[media/portal-data] events load error:", error.message);
    return { ok: false };
  }
  const rows = (data ?? []) as { id: string; name: string; event_date: string | null }[];
  const covers = await getEventCoverSlots(rows.map((r) => r.id));
  return { ok: true, events: rows.map((r) => toPortalEvent(r, covers.get(r.id))) };
}

export interface EventItemsPage {
  event: { id: string; name: string; eventDate: string | null };
  items: PortalMediaItem[];
  nextCursor: string | null;
  /** Drive items this user may remove in one go (same rule as /api/media/drive/remove). */
  removableDriveCount: number;
  canDeleteAll: boolean;
}

export type EventItemsResult =
  | { ok: true; page: EventItemsPage }
  | { ok: false; status: 400 | 404 | 500; error: string };

/** One page of an event's items (processing, ready and hidden; never pending, failed or deleted). */
export async function listEventItems(
  db: SupabaseClient,
  eventId: string,
  caller: { userId: string; role: PortalRole },
  options: { limit: number; cursor: string | null }
): Promise<EventItemsResult> {
  const cursor = options.cursor ? decodeCursor(options.cursor) : null;
  if (options.cursor && !cursor) return { ok: false, status: 400, error: "Invalid cursor." };

  const eventRes = await db.from("events").select("id, name, event_date").eq("id", eventId.toLowerCase()).maybeSingle();
  if (eventRes.error) {
    console.error("[media/portal-data] event load error:", eventRes.error.message);
    return { ok: false, status: 500, error: "Could not load this event." };
  }
  if (!eventRes.data) return { ok: false, status: 404, error: "Event not found." };
  const event = eventRes.data as { id: string; name: string; event_date: string | null };

  let query = db
    .from("media_items")
    .select(PORTAL_ITEM_COLUMNS)
    .eq("event_id", event.id)
    .is("deleted_at", null)
    .in("status", ["processing", "ready", "hidden"])
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(options.limit + 1);
  if (cursor) query = query.or(olderThanFilter(cursor, "created_at"));
  const mediaRes = await query;
  if (mediaRes.error) {
    console.error("[media/portal-data] items load error:", mediaRes.error.message);
    return { ok: false, status: 500, error: "Could not load the uploaded items." };
  }

  const isAdmin = canManageAllUploads(caller.role);
  let driveQuery = db
    .from("media_items")
    .select("id", { count: "exact", head: true })
    .eq("event_id", event.id)
    .eq("source", "drive")
    .is("deleted_at", null);
  if (!isAdmin) driveQuery = driveQuery.eq("uploaded_by", caller.userId);
  const driveRes = await driveQuery;
  if (driveRes.error) console.error("[media/portal-data] drive count error:", driveRes.error.message);

  const ctx = { cdnBase: getStorage()?.config.cdnUrl ?? null, supabaseBase: supabaseBase(), userId: caller.userId, role: caller.role };
  const rows = (mediaRes.data ?? []) as unknown as PortalItemRow[];
  const paged = pageOf(rows, options.limit, (r) => ({ t: r.created_at, id: r.id }));
  return {
    ok: true,
    page: {
      event: { id: event.id, name: event.name, eventDate: event.event_date },
      items: paged.items.map((r) => toPortalItem(r, ctx)),
      nextCursor: paged.nextCursor,
      removableDriveCount: driveRes.count ?? 0,
      canDeleteAll: caller.role === "super_admin",
    },
  };
}