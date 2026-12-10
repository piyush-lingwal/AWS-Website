// Run with:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import { parseAuditQuery, toAuditEntry } from "../../lib/audit/query.ts";

const get = (m: Record<string, string>) => ({ get: (k: string) => m[k] ?? null });
const UID = "3f2b1c9e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";

test("no filters is valid", () => {
  assert.deepEqual(parseAuditQuery(get({})), {
    ok: true,
    value: { action: null, userId: null, resourceType: null, client: null, result: null, from: null, to: null },
  });
});

test("valid filters pass and dates become ISO", () => {
  const r = parseAuditQuery(get({ action: "event.create", userId: UID, resourceType: "event", client: "android", result: "FAILURE", from: "2026-03-01", to: "2026-03-31T10:00:00Z" }));
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.value.action, "event.create");
    assert.equal(r.value.client, "android");
    assert.equal(r.value.from, "2026-03-01T00:00:00.000Z");
    assert.equal(r.value.to, "2026-03-31T10:00:00.000Z");
  }
});

test("bad filters are rejected", () => {
  const bads: Record<string, string>[] = [{ action: "nope.nope" }, { userId: "x" }, { resourceType: "x" }, { client: "ios" }, { result: "maybe" }, { from: "yesterday-ish" }, { from: "2026-04-01", to: "2026-03-01" }];
  for (const bad of bads) {
    assert.equal(parseAuditQuery(get(bad)).ok, false, JSON.stringify(bad));
  }
});

test("registration and application actions are valid filters", () => {
  assert.equal(parseAuditQuery(get({ action: "registration.update" })).ok, true);
  assert.equal(parseAuditQuery(get({ action: "application.delete", resourceType: "application" })).ok, true);
});

test("toAuditEntry builds the sentence and client chip data", () => {
  const e = toAuditEntry({
    id: "a1",
    created_at: "2026-03-01T10:00:00Z",
    action: "event.delete",
    resource_type: "event",
    resource_id: "e1",
    result: "SUCCESS",
    metadata: { name: "Cloud Day" },
    user_id: UID,
    actor_email: "root@x.io",
    actor_role: "super_admin",
    client: "android",
    device_id: "d1",
  });
  assert.equal(e.sentence, "Deleted event \u201cCloud Day\u201d");
  assert.equal(e.label, "Event deleted");
  assert.equal(e.client, "android");
  assert.equal(e.actorEmail, "root@x.io");
});

test("rows from before the migration read actor details from metadata and default to web", () => {
  const e = toAuditEntry({ id: "a2", created_at: "t", action: "mystery.action", resource_type: "x", result: "FAILURE", metadata: { actorEmail: "a@b.c", actorRole: "admin" } });
  assert.equal(e.sentence, "mystery.action");
  assert.equal(e.actorEmail, "a@b.c");
  assert.equal(e.actorRole, "admin");
  assert.equal(e.client, "web");
  assert.equal(e.result, "FAILURE");
});