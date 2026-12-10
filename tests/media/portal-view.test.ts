// Run with:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import { toPortalEvent, toPortalItem, type PortalItemRow } from "../../lib/media/portal-view.ts";

const EVENT = "3f2b1c9e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";
const MEDIA = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

const base: PortalItemRow = {
  id: MEDIA,
  event_id: EVENT,
  uploaded_by: "u1",
  kind: "image",
  purpose: "gallery",
  status: "ready",
  size_bytes: 12345,
  caption: null,
  source: "supabase",
  created_at: "2026-03-01T10:00:00.000Z",
  width: 800,
  height: 600,
  duration_s: null,
  drive_file_id: null,
  web_key: `events/${EVENT}/web/${MEDIA}.webp`,
  thumb_key: `events/${EVENT}/thumb/${MEDIA}.webp`,
  poster_key: null,
};
const ctx = { cdnBase: "https://cdn.example.com", supabaseBase: "https://proj.supabase.co", userId: "u1", role: "media_manager" as const };

test("a ready Supabase item gets public URLs and own-upload permissions", () => {
  const item = toPortalItem(base, ctx);
  assert.equal(item.mine, true);
  assert.equal(item.canManage, true);
  assert.match(item.url ?? "", /^https:\/\/proj\.supabase\.co\/storage\/v1\/object\/public\//);
  assert.match(item.thumbUrl ?? "", /\/thumb\//);
  assert.equal(item.sizeBytes, 12345);
});

test("a media member cannot manage someone else's upload, an admin can", () => {
  const other = { ...base, uploaded_by: "someone-else" };
  assert.equal(toPortalItem(other, ctx).canManage, false);
  assert.equal(toPortalItem(other, ctx).mine, false);
  assert.equal(toPortalItem(other, { ...ctx, role: "admin" }).canManage, true);
  assert.equal(toPortalItem({ ...base, uploaded_by: null }, ctx).canManage, false);
  assert.equal(toPortalItem({ ...base, uploaded_by: null }, { ...ctx, role: "super_admin" }).canManage, true);
});

test("a malformed key gives an item without URLs instead of an error", () => {
  const item = toPortalItem({ ...base, web_key: "events/../../secret.webp", thumb_key: null }, ctx);
  assert.equal(item.url, null);
});

test("a processing item has no URLs yet", () => {
  const item = toPortalItem({ ...base, status: "processing", web_key: null, thumb_key: null }, ctx);
  assert.equal(item.url, null);
  assert.equal(item.thumbUrl, null);
});

test("a Drive video exposes the thumbnail and the player page", () => {
  const item = toPortalItem({ ...base, source: "drive", kind: "video", drive_file_id: "1AbCdEfGhIjKlMnOp", web_key: null, thumb_key: null }, ctx);
  assert.match(item.thumbUrl ?? "", /drive/i);
  assert.match(item.embedUrl ?? "", /drive\.google\.com/);
  assert.equal(item.source, "drive");
});

test("the JSON never carries the uploader id or storage keys", () => {
  const json = JSON.stringify(toPortalItem(base, ctx));
  assert.doesNotMatch(json, /uploaded_by|uploadedBy|original_key|web_key|thumb_key|"u1"/);
});

test("toPortalEvent keeps the cover url when present", () => {
  assert.deepEqual(toPortalEvent({ id: "e", name: "N", event_date: "2026-01-01" }, { url: "https://x/c.jpg" }), { id: "e", name: "N", eventDate: "2026-01-01", coverUrl: "https://x/c.jpg" });
  assert.deepEqual(toPortalEvent({ id: "e", name: "N", event_date: null }, undefined), { id: "e", name: "N", eventDate: null, coverUrl: null });
});