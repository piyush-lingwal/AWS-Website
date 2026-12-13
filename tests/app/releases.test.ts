// Run with:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAppConfig,
  decideGate,
  isRequestRevoked,
  isSessionRevoked,
  pickLatest,
  type RevocationLookups,
  pickMinimumVersionCode,
  validateReleaseInput,
  type ReleaseRow,
} from "../../lib/app/releases.ts";

const row = (code: number, extra: Partial<ReleaseRow> = {}): ReleaseRow => ({
  version_name: `1.0.${code}`,
  version_code: code,
  download_url: `https://example.com/${code}.apk`,
  release_notes: null,
  is_mandatory: false,
  published_at: "2026-01-01T00:00:00Z",
  withdrawn_at: null,
  ...extra,
});

test("latest is the highest non-withdrawn version code", () => {
  const rows = [row(3, { withdrawn_at: "2026-02-01T00:00:00Z" }), row(2), row(1)];
  assert.equal(pickLatest(rows)?.version_code, 2);
  assert.equal(pickLatest([]), null);
});

test("minimum is the highest mandatory non-withdrawn code", () => {
  const rows = [row(5), row(4, { is_mandatory: true }), row(3, { is_mandatory: true }), row(6, { is_mandatory: true, withdrawn_at: "x" })];
  assert.equal(pickMinimumVersionCode(rows), 4);
  assert.equal(pickMinimumVersionCode([row(1)]), null);
});

test("buildAppConfig exposes camelCase info and empty notes as text", () => {
  const cfg = buildAppConfig([row(2, { is_mandatory: true }), row(1)]);
  assert.equal(cfg.minimumVersionCode, 2);
  assert.equal(cfg.latest?.versionCode, 2);
  assert.equal(cfg.latest?.releaseNotes, "");
  assert.deepEqual(buildAppConfig([]), { latest: null, minimumVersionCode: null });
});

test("decideGate: below minimum needs an update, absent build or no minimum passes, revoked wins", () => {
  assert.equal(decideGate({ appBuild: 3, minimumVersionCode: 4, sessionRevoked: false }), "update_required");
  assert.equal(decideGate({ appBuild: 4, minimumVersionCode: 4, sessionRevoked: false }), "ok");
  assert.equal(decideGate({ appBuild: null, minimumVersionCode: 4, sessionRevoked: false }), "ok");
  assert.equal(decideGate({ appBuild: 1, minimumVersionCode: null, sessionRevoked: false }), "ok");
  assert.equal(decideGate({ appBuild: 1, minimumVersionCode: 4, sessionRevoked: true }), "revoked");
});

test("isSessionRevoked: only the revoked session is rejected, a new sign-in is not", () => {
  const dev = { revoked_at: "2026-01-01T00:00:00Z", auth_session_id: "s1" };
  assert.equal(isSessionRevoked(dev, "s1"), true);
  assert.equal(isSessionRevoked(dev, "s2"), false);
  assert.equal(isSessionRevoked(dev, null), true);
  assert.equal(isSessionRevoked({ revoked_at: null, auth_session_id: "s1" }, "s1"), false);
  assert.equal(isSessionRevoked(null, "s1"), false);
});

// Fake app_devices rows of one user, queried the way lib/app/gate.ts does.
function lookups(devices: { installation_id: string; auth_session_id: string | null; revoked_at: string | null }[]): RevocationLookups {
  return {
    devicesForSession: async (sid) => devices.filter((d) => d.auth_session_id === sid && d.revoked_at !== null),
    deviceForInstallation: async (iid) => devices.find((d) => d.installation_id === iid) ?? null,
  };
}

test("isRequestRevoked: a revoked session is rejected without X-Installation-Id", async () => {
  const db = lookups([{ installation_id: "i1", auth_session_id: "s1", revoked_at: "2026-01-01T00:00:00Z" }]);
  assert.equal(await isRequestRevoked({ sessionId: "s1", installationId: null }, db), true);
  // A made-up installation id does not help either.
  assert.equal(await isRequestRevoked({ sessionId: "s1", installationId: "other" }, db), true);
});

test("isRequestRevoked: a fresh sign-in (different session id) on a revoked device is allowed", async () => {
  const db = lookups([{ installation_id: "i1", auth_session_id: "s1", revoked_at: "2026-01-01T00:00:00Z" }]);
  assert.equal(await isRequestRevoked({ sessionId: "s2", installationId: "i1" }, db), false);
  assert.equal(await isRequestRevoked({ sessionId: "s2", installationId: null }, db), false);
});

test("isRequestRevoked: without a session id only the installation row decides", async () => {
  const db = lookups([
    { installation_id: "i1", auth_session_id: "s1", revoked_at: "2026-01-01T00:00:00Z" },
    { installation_id: "i2", auth_session_id: "s2", revoked_at: null },
  ]);
  assert.equal(await isRequestRevoked({ sessionId: null, installationId: "i1" }, db), true);
  assert.equal(await isRequestRevoked({ sessionId: null, installationId: "i2" }, db), false);
  assert.equal(await isRequestRevoked({ sessionId: null, installationId: null }, db), false);
});

test("validateReleaseInput accepts a good release and trims it", () => {
  const r = validateReleaseInput({ versionName: " 1.2.0 ", versionCode: "12", downloadUrl: "https://github.com/o/r/releases/download/v1/a.apk", releaseNotes: " Fixes ", isMandatory: true });
  assert.ok(r.ok);
  if (r.ok) {
    assert.deepEqual(r.value, { versionName: "1.2.0", versionCode: 12, downloadUrl: "https://github.com/o/r/releases/download/v1/a.apk", releaseNotes: "Fixes", isMandatory: true });
  }
});

test("validateReleaseInput rejects http, bad codes, long notes", () => {
  const base = { versionName: "1.0.0", versionCode: 1, downloadUrl: "https://x.test/a.apk" };
  assert.equal(validateReleaseInput({ ...base, downloadUrl: "http://x.test/a.apk" }).ok, false);
  assert.equal(validateReleaseInput({ ...base, downloadUrl: "not a url" }).ok, false);
  assert.equal(validateReleaseInput({ ...base, versionCode: 0 }).ok, false);
  assert.equal(validateReleaseInput({ ...base, versionCode: "1.5" }).ok, false);
  assert.equal(validateReleaseInput({ ...base, versionName: "" }).ok, false);
  assert.equal(validateReleaseInput({ ...base, releaseNotes: "x".repeat(2001) }).ok, false);
  assert.equal(validateReleaseInput({ ...base, isMandatory: "yes" }).ok, false);
  assert.equal(validateReleaseInput(base).ok, true);
});
