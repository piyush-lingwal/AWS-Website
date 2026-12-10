// Run with:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_AUTHORIZATION_LENGTH,
  looksLikeJwt,
  parseAuthorization,
  parseClientHeaders,
  sessionIdFromJwt,
} from "../../lib/auth/bearer.ts";

const b64url = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const SID = "123e4567-e89b-42d3-a456-426614174000";
const JWT = `${b64url({ alg: "HS256" })}.${b64url({ session_id: SID })}.sig_-abc`;

test("no Authorization header means the cookie path", () => {
  assert.deepEqual(parseAuthorization(null), { kind: "none" });
  assert.deepEqual(parseAuthorization(undefined), { kind: "none" });
});

test("a well-formed Bearer token is parsed (scheme is case-insensitive)", () => {
  assert.deepEqual(parseAuthorization(`Bearer ${JWT}`), { kind: "bearer", token: JWT });
  assert.deepEqual(parseAuthorization(`bearer ${JWT}`), { kind: "bearer", token: JWT });
});

test("malformed headers are invalid, not 'none'", () => {
  for (const h of [
    "",
    "Bearer",
    "Bearer ",
    `Basic ${JWT}`,
    JWT,
    `Bearer ${JWT} extra`,
    "Bearer not-a-jwt",
    "Bearer a.b",
    "Bearer a.b.c.d",
    "Bearer a..c",
    "Bearer a.b.c$",
  ]) {
    assert.deepEqual(parseAuthorization(h), { kind: "invalid" }, `header: ${JSON.stringify(h)}`);
  }
});

test("headers over 4096 characters are invalid", () => {
  const big = `Bearer a.b.${"c".repeat(MAX_AUTHORIZATION_LENGTH)}`;
  assert.deepEqual(parseAuthorization(big), { kind: "invalid" });
  const edge = "Bearer a.b." + "c".repeat(MAX_AUTHORIZATION_LENGTH - "Bearer a.b.".length);
  assert.equal(edge.length, MAX_AUTHORIZATION_LENGTH);
  assert.equal(parseAuthorization(edge).kind, "bearer");
});

test("looksLikeJwt needs three base64url parts", () => {
  assert.equal(looksLikeJwt(JWT), true);
  assert.equal(looksLikeJwt("a.b"), false);
  assert.equal(looksLikeJwt("a.b.c+"), false);
});

test("client headers: android only when X-Client says so", () => {
  const h = (m: Record<string, string>) => (n: string) => m[n];
  assert.equal(parseClientHeaders(h({ "x-client": "android" })).client, "android");
  assert.equal(parseClientHeaders(h({ "x-client": "ANDROID" })).client, "android");
  assert.equal(parseClientHeaders(h({ "x-client": "ios" })).client, "web");
  assert.equal(parseClientHeaders(h({})).client, "web");
});

test("installation id must be a UUID", () => {
  const get = (v: string) => (n: string) => (n === "x-installation-id" ? v : undefined);
  const ok = parseClientHeaders(get(SID.toUpperCase()));
  assert.equal(ok.installationId, SID);
  assert.equal(ok.installationIdInvalid, false);
  const bad = parseClientHeaders(get("nope"));
  assert.equal(bad.installationId, null);
  assert.equal(bad.installationIdInvalid, true);
  const absent = parseClientHeaders(() => undefined);
  assert.equal(absent.installationId, null);
  assert.equal(absent.installationIdInvalid, false);
});

test("app build must be a positive integer", () => {
  const get = (v: string) => (n: string) => (n === "x-app-build" ? v : undefined);
  assert.equal(parseClientHeaders(get("42")).appBuild, 42);
  for (const v of ["0", "-1", "1.5", "abc", "01", "99999999999"]) {
    const r = parseClientHeaders(get(v));
    assert.equal(r.appBuild, null, v);
    assert.equal(r.appBuildInvalid, true, v);
  }
  assert.equal(parseClientHeaders(() => undefined).appBuildInvalid, false);
});

test("sessionIdFromJwt reads session_id and tolerates junk", () => {
  assert.equal(sessionIdFromJwt(JWT), SID);
  assert.equal(sessionIdFromJwt("a.b.c"), null);
  assert.equal(sessionIdFromJwt("nope"), null);
  assert.equal(sessionIdFromJwt(`x.${b64url({ session_id: "not-a-uuid" })}.z`), null);
});
