// Run with:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import { resolveRequestUser, type ResolveDeps } from "../../lib/auth/request-user.ts";

type U = { id: string };
const b64url = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const SID = "123e4567-e89b-42d3-a456-426614174000";
const INST = "223e4567-e89b-42d3-a456-426614174111";
const JWT = `${b64url({ alg: "HS256" })}.${b64url({ session_id: SID })}.sig`;

function deps(over: Partial<ResolveDeps<U>> = {}, calls: string[] = []): ResolveDeps<U> {
  return {
    authorization: null,
    header: () => undefined,
    getUserForToken: async () => {
      calls.push("token");
      return { id: "bearer-user" };
    },
    getCookieSession: async () => {
      calls.push("cookie");
      return { user: { id: "cookie-user" }, accessToken: JWT };
    },
    ...over,
  };
}

test("no header uses the cookie session and reports web", async () => {
  const calls: string[] = [];
  const r = await resolveRequestUser(deps({}, calls));
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.user.id, "cookie-user");
  assert.equal(r.auth.mode, "cookie");
  assert.equal(r.auth.client, "web");
  assert.equal(r.auth.sessionId, SID);
  assert.deepEqual(calls, ["cookie"]);
});

test("a valid Bearer wins over cookies and exposes app headers", async () => {
  const calls: string[] = [];
  const headers: Record<string, string> = {
    "x-client": "android",
    "x-app-build": "7",
    "x-installation-id": INST,
  };
  const r = await resolveRequestUser(
    deps({ authorization: `Bearer ${JWT}`, header: (n) => headers[n] }, calls)
  );
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.user.id, "bearer-user");
  assert.deepEqual(r.auth, {
    mode: "bearer",
    accessToken: JWT,
    sessionId: SID,
    client: "android",
    installationId: INST,
    appBuild: 7,
  });
  assert.deepEqual(calls, ["token"], "cookies must not be consulted");
});

test("a malformed Bearer is unauthenticated even when cookies are valid", async () => {
  const calls: string[] = [];
  const r = await resolveRequestUser(deps({ authorization: "Bearer junk" }, calls));
  assert.equal(r.ok, false);
  assert.deepEqual(calls, []);
});

test("a Bearer rejected by the Auth server is unauthenticated (no cookie fallback)", async () => {
  const calls: string[] = [];
  const r = await resolveRequestUser(
    deps({ authorization: `Bearer ${JWT}`, getUserForToken: async () => null }, calls)
  );
  assert.equal(r.ok, false);
  assert.deepEqual(calls, []);
});

test("a throwing token check or cookie read fails closed", async () => {
  const boom = async () => {
    throw new Error("down");
  };
  assert.equal((await resolveRequestUser(deps({ authorization: `Bearer ${JWT}`, getUserForToken: boom }))).ok, false);
  assert.equal((await resolveRequestUser(deps({ getCookieSession: boom }))).ok, false);
});

test("no cookie session means unauthenticated", async () => {
  const r = await resolveRequestUser(deps({ getCookieSession: async () => null }));
  assert.equal(r.ok, false);
});

test("cookie callers cannot claim to be the android app", async () => {
  const r = await resolveRequestUser(deps({ header: (n) => (n === "x-client" ? "android" : undefined) }));
  assert.ok(r.ok);
  if (r.ok) assert.equal(r.auth.client, "web");
});
