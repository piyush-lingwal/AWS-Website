// ============================================================
// Replacing an event's cover (SERVER ONLY)
// ============================================================
//
// An event has one cover slot (unique index media_items_one_cover_per_event_idx
// on non-deleted rows). To replace the cover, the old row is soft-deleted
// (deleted_at) so the new one can take the slot. Supabase files are removed
// right away; S3 files are purged later by the cleanup cron (lib/media/cleanup.ts).
// ============================================================
import type { SupabaseClient } from "@supabase/supabase-js";
import { removeSupabaseFiles } from "@/lib/storage/supabase-storage";

/** Soft-deletes the current cover slot of an event. Returns its id, or null when there was none. */
export async function releaseCoverSlot(db: SupabaseClient, eventId: string): Promise<string | null> {
  const found = await db
    .from("media_items")
    .select("id, event_id, source, original_key, web_key, thumb_key")
    .eq("event_id", eventId)
    .eq("purpose", "cover")
    .is("deleted_at", null)
    .neq("status", "failed")
    .maybeSingle();
  if (found.error) throw new Error(`cover lookup failed: ${found.error.message}`);
  const row = found.data;
  if (!row) return null;

  const released = await db
    .from("media_items")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", row.id)
    .is("deleted_at", null);
  if (released.error) throw new Error(`cover release failed: ${released.error.message}`);

  if (row.source === "supabase") {
    try {
      await removeSupabaseFiles(db, row);
    } catch (err) {
      console.error("[media/cover] file removal failed:", row.id, err instanceof Error ? err.message : err);
    }
  }
  return row.id as string;
}
