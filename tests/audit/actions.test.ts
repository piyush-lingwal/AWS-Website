// Run with:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import {
  AUDIT_ACTIONS,
  MAX_METADATA_BYTES,
  MAX_METADATA_STRING,
  describe,
  isAuditAction,
  sanitizeMetadata,
} from "../../lib/audit/actions.ts";

test("every catalogue entry is well-formed", () => {
  const names = Object.keys(AUDIT_ACTIONS);
  assert.ok(names.length >= 25);
  for (const name of names) {
    assert.match(name, /^[a-z_]+\.[a-z_]+$/, name);
    const entry = AUDIT_ACTIONS[name as keyof typeof AUDIT_ACTIONS];
    assert.ok(entry.resourceType.length > 0, name);
    assert.ok(entry.label.length > 0, name);
  }
});

test("isAuditAction narrows known names only", () => {
  assert.equal(isAuditAction("event.create"), true);
  assert.equal(isAuditAction("nope.nope"), false);
  assert.equal(isAuditAction(""), false);
});

test("describe() words an attendance-only event update as on/off", () => {
  const m = { name: "Cloud Day", fields: ["attendance_open"] };
  assert.equal(describe("event.update", { ...m, attendanceOpen: true }), "Turned attendance on for “Cloud Day”");
  assert.equal(describe("event.update", { ...m, attendanceOpen: false }), "Turned attendance off for “Cloud Day”");
  assert.equal(describe("event.update", { name: "Cloud Day", fields: ["name"] }), "Updated event “Cloud Day”");
});

test("describe() writes a sentence from metadata", () => {
  assert.equal(describe("event.create", { name: "Cloud Day" }), "Created event “Cloud Day”");
  assert.equal(describe("event.delete", { name: "Cloud Day" }), "Deleted event “Cloud Day”");
  assert.equal(
    describe("event.participants_import", { eventName: "Cloud Day", count: 12 }),
    "Imported 12 attendees into “Cloud Day”"
  );
});

test("describe() degrades gracefully with missing or odd metadata", () => {
  assert.equal(describe("event.create", {}), "Created an event");
  assert.equal(describe("event.create", null), "Created an event");
  assert.equal(describe("event.create", { name: 5 }), "Created an event");
  assert.equal(describe("something.unknown", { name: "x" }), "something.unknown");
  assert.equal(describe("bulk.delete", { count: 3, kind: "events" }), "Bulk deleted 3 events");
  assert.equal(describe("bulk.delete", { count: 1 }), "Bulk deleted 1 record");
});

test("sanitizeMetadata drops password, token and secret keys at any depth", () => {
  const out = sanitizeMetadata({
    name: "x",
    password: "hunter2",
    tempPassword: "abc",
    newPassword: "abc",
    access_token: "t",
    refreshToken: "t",
    Authorization: "Bearer a.b.c",
    apiKey: "k",
    secret: "s",
    cookie: "c",
    nested: { ok: 1, Password: "p", deeper: { token: "t", keep: true } },
    list: [{ password: "p", id: 1 }],
  });
  assert.deepEqual(out, { name: "x", nested: { ok: 1, deeper: { keep: true } }, list: [{ id: 1 }] });
});

test("sanitizeMetadata truncates strings and caps arrays", () => {
  const out = sanitizeMetadata({ long: "a".repeat(500), arr: Array.from({ length: 50 }, (_, i) => i) });
  assert.equal((out.long as string).length, MAX_METADATA_STRING);
  assert.ok((out.long as string).endsWith("…"));
  assert.equal((out.arr as unknown[]).length, 20);
});

test("sanitizeMetadata keeps the result under 4 KB and flags truncation", () => {
  const big: Record<string, unknown> = {};
  for (let i = 0; i < 60; i++) big[`key${i}`] = "v".repeat(150);
  const out = sanitizeMetadata(big);
  assert.ok(Buffer.byteLength(JSON.stringify(out)) <= MAX_METADATA_BYTES);
  assert.equal(out._truncated, true);
  assert.ok(Object.keys(out).length > 3);
});

test("sanitizeMetadata handles non-objects, cycles, and unserialisable values", () => {
  assert.deepEqual(sanitizeMetadata(null), {});
  assert.deepEqual(sanitizeMetadata("text"), {});
  assert.deepEqual(sanitizeMetadata([1, 2]), {});
  const cyc: Record<string, unknown> = { a: 1 };
  cyc.self = cyc;
  const out = sanitizeMetadata(cyc);
  assert.equal(out.a, 1);
  const odd = sanitizeMetadata({ f: () => 1, u: undefined, n: null, d: new Date("2026-01-02T00:00:00Z"), b: BigInt(10) });
  assert.deepEqual(odd, { n: null, d: "2026-01-02T00:00:00.000Z", b: "10" });
});

test("sanitizeMetadata does not mutate its input", () => {
  const input = { password: "p", name: "n" };
  sanitizeMetadata(input);
  assert.deepEqual(input, { password: "p", name: "n" });
});

test("admin_user.create is catalogued and its sentence never needs a password", () => {
  assert.equal(isAuditAction("admin_user.create"), true);
  assert.equal(AUDIT_ACTIONS["admin_user.create"].label, "Created admin account");
  assert.equal(AUDIT_ACTIONS["admin_user.create"].resourceType, "admin_user");
  assert.equal(describe("admin_user.create", { email: "a@b.co", role: "admin" }), "Created an admin account for “a@b.co” (as Admin)");
  assert.equal(describe("admin_user.create", { email: "a@b.co", role: "super_admin" }), "Created an admin account for “a@b.co” (as Super admin)");
  assert.equal(describe("admin_user.create", {}), "Created an admin account");
  assert.deepEqual(sanitizeMetadata({ email: "a@b.co", temporaryPassword: "x" }), { email: "a@b.co" });
});

test("app_release.announce sentences cover APK and OTA, singular and plural", () => {
  assert.equal(AUDIT_ACTIONS["app_release.announce"].label, "Update announced");
  assert.equal(describe("app_release.announce", { kind: "apk", versionName: "1.0.1", created: 3 }), "Announced app version 1.0.1 (3 people notified)");
  assert.equal(describe("app_release.announce", { kind: "apk", versionName: "1.0.1", created: 1 }), "Announced app version 1.0.1 (1 person notified)");
  assert.equal(describe("app_release.announce", { kind: "ota", created: 3 }), "Announced an over-the-air update (3 people notified)");
  assert.equal(describe("app_release.announce", {}), "Announced an app version");
});

test("event.cover_change sentence names the event when known", () => {
  assert.equal(AUDIT_ACTIONS["event.cover_change"].label, "Changed event cover");
  assert.equal(AUDIT_ACTIONS["event.cover_change"].resourceType, "event");
  assert.equal(describe("event.cover_change", { eventName: "Hack Day" }), "Changed the cover of “Hack Day”");
  assert.equal(describe("event.cover_change", {}), "Changed an event cover");
});
