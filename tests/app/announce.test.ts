// Run with:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import { announceAuditMetadata, announceParams, dedupeKeyFor, validateAnnounceInput } from "../../lib/app/announce.ts";

const GROUP = "123E4567-E89B-42D3-A456-426614174000";

test("apk input needs a positive whole version code", () => {
  assert.deepEqual(validateAnnounceInput({ kind: "apk", versionCode: 7 }), { ok: true, value: { kind: "apk", versionCode: 7 } });
  for (const versionCode of [0, -1, 1.5, "7", null, 2_100_000_001, undefined]) {
    assert.equal(validateAnnounceInput({ kind: "apk", versionCode }).ok, false, String(versionCode));
  }
});

test("ota input needs a UUID group id and an optional safe version name", () => {
  const v = validateAnnounceInput({ kind: "ota", groupId: GROUP, versionName: "1.0.1" });
  assert.deepEqual(v, { ok: true, value: { kind: "ota", groupId: GROUP.toLowerCase(), versionName: "1.0.1" } });
  assert.deepEqual(validateAnnounceInput({ kind: "ota", groupId: GROUP }), {
    ok: true,
    value: { kind: "ota", groupId: GROUP.toLowerCase(), versionName: null },
  });
  assert.equal(validateAnnounceInput({ kind: "ota", groupId: "not-a-uuid" }).ok, false);
  assert.equal(validateAnnounceInput({ kind: "ota" }).ok, false);
});

test("a hostile version name is rejected", () => {
  for (const versionName of ["1.0\n1", "bad name", "x".repeat(41), "<b>1</b>", "", 5]) {
    assert.equal(validateAnnounceInput({ kind: "ota", groupId: GROUP, versionName }).ok, false, String(versionName));
  }
});

test("unknown kinds and non-objects are rejected", () => {
  for (const raw of [null, undefined, "apk", 3, [], {}, { kind: "ios" }]) {
    assert.equal(validateAnnounceInput(raw).ok, false);
  }
});

test("dedupe keys are stable, distinct per release and within 80 characters", () => {
  assert.equal(dedupeKeyFor({ kind: "apk", versionCode: 7 }), "app_update:apk:7");
  assert.equal(dedupeKeyFor({ kind: "apk", versionCode: 7 }), dedupeKeyFor({ kind: "apk", versionCode: 7 }));
  assert.notEqual(dedupeKeyFor({ kind: "apk", versionCode: 7 }), dedupeKeyFor({ kind: "apk", versionCode: 8 }));
  const ota = dedupeKeyFor({ kind: "ota", groupId: GROUP, versionName: null });
  assert.equal(ota, `app_update:ota:${GROUP.toLowerCase()}`);
  assert.ok(ota.length <= 80);
  assert.equal(ota, dedupeKeyFor({ kind: "ota", groupId: GROUP.toLowerCase(), versionName: "9.9.9" }));
});

test("apk params come from the database row, ota params from the validated name", () => {
  assert.deepEqual(announceParams({ kind: "apk", versionCode: 2 }, { version_name: "1.0.1", is_mandatory: true }), {
    kind: "apk",
    version: "1.0.1",
    mandatory: 1,
  });
  assert.equal(announceParams({ kind: "apk", versionCode: 2 }, { version_name: "1.0.1", is_mandatory: false }).mandatory, 0);
  assert.deepEqual(announceParams({ kind: "ota", groupId: GROUP, versionName: "1.0.1" }, null), { kind: "ota", version: "1.0.1" });
});

test("audit metadata carries the counts and no free text", () => {
  const counts = { recipients: 3, created: 2, duplicates: 1 };
  assert.deepEqual(announceAuditMetadata({ kind: "apk", versionCode: 2 }, { version_name: "1.0.1", is_mandatory: false }, counts), {
    kind: "apk",
    versionName: "1.0.1",
    versionCode: 2,
    ...counts,
  });
  assert.deepEqual(announceAuditMetadata({ kind: "ota", groupId: GROUP, versionName: null }, null, counts), {
    kind: "ota",
    versionName: null,
    groupId: GROUP,
    ...counts,
  });
});
