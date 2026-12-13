// Run with:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import {
  GROUP_WINDOW_MS,
  MAX_BODY,
  MAX_TITLE,
  NOTIFICATION_TYPE_LIST,
  audienceOf,
  buildNotification,
  groupKeyFor,
  isGrouped,
  isNotificationType,
  preferenceTypesFor,
} from "../../lib/notifications/catalogue.ts";

test("every type builds text within the limits and an in-app link", () => {
  assert.ok(NOTIFICATION_TYPE_LIST.length >= 9);
  for (const type of NOTIFICATION_TYPE_LIST) {
    const n = buildNotification(type, { actor: "A".repeat(400), name: "N".repeat(400), eventName: "E".repeat(400), uploader: "U", summary: "S", change: "reset the password of", state: "off", member: "M" }, 3);
    assert.ok(n.title.length > 0 && n.title.length <= MAX_TITLE, type);
    assert.ok(n.body.length > 0 && n.body.length <= MAX_BODY, type);
    assert.match(n.link, /^\//, type);
    assert.ok(n.channel === "activity" || n.channel === "admin_alerts");
  }
});

test("grouped types pluralise with the count, others ignore it", () => {
  assert.equal(buildNotification("application_new", { name: "Asha" }, 1).title, "New application");
  assert.equal(buildNotification("application_new", { name: "Asha" }, 4).title, "4 new applications");
  assert.match(buildNotification("media_uploaded", { uploader: "Ravi", eventName: "Cloud Day" }, 12).body, /Ravi uploaded 12 items to Cloud Day/);
  assert.equal(buildNotification("event_deleted", { actor: "Sam", eventName: "X" }, 9).title, "Event deleted");
});

test("push payload text never contains e-mail addresses or phone numbers from the catalogue", () => {
  for (const type of NOTIFICATION_TYPE_LIST) {
    const n = buildNotification(type, {}, 1);
    assert.doesNotMatch(`${n.title} ${n.body}`, /@|\+91|\d{10}/);
  }
});

test("audiences follow the agreed rules", () => {
  assert.equal(audienceOf("application_new"), "admins");
  assert.equal(audienceOf("media_uploaded"), "admins");
  for (const t of ["attendance_changed", "registration_changed", "event_deleted", "bulk_deleted", "application_deleted", "media_account_changed"] as const) {
    assert.equal(audienceOf(t), "super_admins", t);
  }
  assert.equal(isGrouped("application_new"), true);
  assert.equal(isGrouped("media_uploaded"), true);
  assert.equal(isGrouped("event_deleted"), false);
});

test("group key changes every 10 minutes and per scope", () => {
  const t0 = 1_700_000_000_000;
  const a = groupKeyFor("media_uploaded", "e1:u1", t0);
  assert.equal(a, groupKeyFor("media_uploaded", "e1:u1", t0 + 1000));
  assert.notEqual(a, groupKeyFor("media_uploaded", "e1:u1", t0 + GROUP_WINDOW_MS));
  assert.notEqual(a, groupKeyFor("media_uploaded", "e1:u2", t0));
});

test("isNotificationType and preference lists", () => {
  assert.equal(isNotificationType("application_new"), true);
  assert.equal(isNotificationType("nope"), false);
  assert.equal(isNotificationType(5), false);
  assert.equal(preferenceTypesFor("super_admin").length, NOTIFICATION_TYPE_LIST.length);
  assert.deepEqual(preferenceTypesFor("admin").map((p) => p.type), ["application_new", "media_uploaded", "app_update"]);
  assert.deepEqual(preferenceTypesFor("media_manager").map((p) => p.type), ["app_update"]);
});
test("app_update goes to everyone and words APK and OTA updates", () => {
  assert.equal(audienceOf("app_update"), "everyone");
  assert.equal(isGrouped("app_update"), false);
  const apk = buildNotification("app_update", { kind: "apk", version: "1.0.1" });
  assert.equal(apk.title, "SBG Admin 1.0.1 is available");
  assert.equal(apk.body, "A new version is ready. Open the app to download it.");
  assert.equal(apk.link, "/app-update");
  assert.equal(apk.channel, "activity");
  assert.equal(buildNotification("app_update", { kind: "apk", version: "1.0.1", mandatory: 1 }).body, "This update is required. Open the app to download it.");
  const ota = buildNotification("app_update", { kind: "ota", version: "1.0.1" });
  assert.equal(ota.title, "SBG Admin update ready");
  assert.equal(ota.body, "A new update is ready. Open the app and restart to apply it.");
});
