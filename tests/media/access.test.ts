import test from "node:test";
import assert from "node:assert/strict";
import { canChangeEventCover, canManageUpload, uploadTargetFor } from "../../lib/media/access.ts";

test("admins manage any upload, including orphaned ones", () => {
  for (const role of ["super_admin", "admin"] as const) {
    assert.equal(canManageUpload(role, "u1", "u2"), true);
    assert.equal(canManageUpload(role, "u1", null), true);
  }
});

test("media members manage only their own uploads", () => {
  assert.equal(canManageUpload("media_manager", "u1", "u1"), true);
  assert.equal(canManageUpload("media_manager", "u1", "u2"), false);
  assert.equal(canManageUpload("media_manager", "u1", null), false);
});

test("admins keep whatever storage they asked for", () => {
  for (const role of ["super_admin", "admin"] as const) {
    assert.deepEqual(uploadTargetFor(role, "s3"), { ok: true, value: undefined });
    assert.deepEqual(uploadTargetFor(role, undefined), { ok: true, value: undefined });
  }
});

test("media members are pinned to the member storage target", () => {
  assert.deepEqual(uploadTargetFor("media_manager", undefined), { ok: true, value: "supabase" });
  assert.deepEqual(uploadTargetFor("media_manager", "supabase"), { ok: true, value: "supabase" });
  const r = uploadTargetFor("media_manager", "s3");
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "Media members cannot choose where files are stored.");
  assert.equal(uploadTargetFor("media_manager", 5).ok, false);
});

test("every portal role may change an event cover", () => {
  for (const role of ["super_admin", "admin", "media_manager"] as const) {
    assert.equal(canChangeEventCover(role), true);
  }
});
