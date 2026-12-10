// Run with:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import { canRevokeDevice, isDeviceActive, isExpoPushToken, toDeviceDto, validateDeviceInput, type DeviceRow } from "../../lib/app/devices.ts";

const row: DeviceRow = {
  id: "d1",
  user_id: "u1",
  installation_id: "i1",
  auth_session_id: "s1",
  device_name: null,
  os_version: "Android 15",
  app_version: "1.0.0",
  app_build: 3,
  expo_push_token: "ExponentPushToken[abcdefghijklmnop]",
  push_enabled: true,
  user_label: null,
  created_at: "2026-01-01T00:00:00Z",
  last_seen_at: "2026-01-02T00:00:00Z",
  signed_out_at: null,
  revoked_at: null,
  revoked_by: null,
};

test("push token format", () => {
  assert.equal(isExpoPushToken("ExponentPushToken[abcdefghijklmnop]"), true);
  assert.equal(isExpoPushToken("ExpoPushToken[abcdefghijklmnop]"), true);
  assert.equal(isExpoPushToken("fcm:abc"), false);
  assert.equal(isExpoPushToken("ExponentPushToken[]"), false);
});

test("validateDeviceInput trims text, keeps token semantics", () => {
  const r = validateDeviceInput({ deviceName: "  Pixel   8 ", osVersion: "Android 15", appVersion: "1.0.0", expoPushToken: "ExponentPushToken[abcdefghijklmnop]", pushEnabled: true });
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.value.deviceName, "Pixel 8");
    assert.equal(r.value.expoPushToken, "ExponentPushToken[abcdefghijklmnop]");
  }
  const none = validateDeviceInput({});
  assert.ok(none.ok);
  if (none.ok) assert.equal(none.value.expoPushToken, undefined);
  const cleared = validateDeviceInput({ expoPushToken: null });
  assert.ok(cleared.ok);
  if (cleared.ok) assert.equal(cleared.value.expoPushToken, null);
});

test("validateDeviceInput rejects bad input", () => {
  assert.equal(validateDeviceInput(null).ok, false);
  assert.equal(validateDeviceInput([]).ok, false);
  assert.equal(validateDeviceInput({ deviceName: "x".repeat(81) }).ok, false);
  assert.equal(validateDeviceInput({ deviceName: 5 }).ok, false);
  assert.equal(validateDeviceInput({ expoPushToken: "bogus" }).ok, false);
  assert.equal(validateDeviceInput({ pushEnabled: "yes" }).ok, false);
});

test("owner or super admin may revoke", () => {
  assert.equal(canRevokeDevice({ id: "u1", role: "admin" }, { user_id: "u1" }), true);
  assert.equal(canRevokeDevice({ id: "u2", role: "admin" }, { user_id: "u1" }), false);
  assert.equal(canRevokeDevice({ id: "u2", role: "super_admin" }, { user_id: "u1" }), true);
  assert.equal(canRevokeDevice({ id: "u2", role: "media_manager" }, { user_id: "u1" }), false);
});

test("toDeviceDto never exposes the push token or session id", () => {
  const dto = toDeviceDto(row, "i1");
  assert.equal(dto.isCurrent, true);
  assert.equal(dto.hasPushToken, true);
  assert.equal(dto.deviceName, "Android device");
  const json = JSON.stringify(dto);
  assert.doesNotMatch(json, /ExponentPushToken|auth_session|installation/i);
  assert.equal(toDeviceDto(row, "other").isCurrent, false);
  assert.equal(toDeviceDto(row, null).isCurrent, false);
});

test("isDeviceActive", () => {
  assert.equal(isDeviceActive(row), true);
  assert.equal(isDeviceActive({ ...row, signed_out_at: "x" }), false);
  assert.equal(isDeviceActive({ ...row, revoked_at: "x" }), false);
});
