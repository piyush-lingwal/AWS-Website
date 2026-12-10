// ============================================================
// Bearer / app-header parsing — PURE logic (no framework or Node imports)
// ============================================================
//
// The Android admin app sends  Authorization: Bearer <supabase access token>
// plus X-Client / X-App-Build / X-Installation-Id. The website keeps using
// cookies. This module only parses and validates strings; it never decides
// who a user is (lib/auth/request-user.ts does that).
//
// Rules (design.md, "Validation rules for external input"):
//   Authorization     optional; "Bearer <jwt>", <= 4096 chars, 3 base64url parts
//   X-Installation-Id UUID
//   X-App-Build       positive integer
//   X-Client          "android", anything else (or absent) is "web"
//
// ============================================================

export const MAX_AUTHORIZATION_LENGTH = 4096;

export type ParsedAuthorization =
  | { kind: "none" }
  | { kind: "invalid" }
  | { kind: "bearer"; token: string };

export type ClientKind = "web" | "android";

export interface ClientHeaders {
  client: ClientKind;
  /** null when absent OR malformed; see installationIdInvalid. */
  installationId: string | null;
  installationIdInvalid: boolean;
  /** null when absent OR malformed; see appBuildInvalid. */
  appBuild: number | null;
  appBuildInvalid: boolean;
}

const BASE64URL_PART = /^[A-Za-z0-9_-]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POSITIVE_INT = /^[1-9][0-9]{0,9}$/;

/** Three non-empty base64url parts separated by dots. */
export function looksLikeJwt(token: string): boolean {
  const parts = token.split(".");
  return parts.length === 3 && parts.every((p) => p.length > 0 && BASE64URL_PART.test(p));
}

/**
 * No header => "none" (cookie path). Any header that is present but not a
 * well-formed Bearer token => "invalid" (must be treated as unauthenticated,
 * even when cookies exist).
 */
export function parseAuthorization(header: string | null | undefined): ParsedAuthorization {
  if (header === null || header === undefined) return { kind: "none" };
  if (header.length === 0 || header.length > MAX_AUTHORIZATION_LENGTH) return { kind: "invalid" };
  const match = /^Bearer ([^\s]+)$/i.exec(header);
  if (!match) return { kind: "invalid" };
  const token = match[1];
  if (!looksLikeJwt(token)) return { kind: "invalid" };
  return { kind: "bearer", token };
}

export function isUuidString(value: string): boolean {
  return UUID.test(value);
}

export function parseClientHeaders(get: (name: string) => string | null | undefined): ClientHeaders {
  const clientRaw = get("x-client");
  const client: ClientKind = clientRaw?.trim().toLowerCase() === "android" ? "android" : "web";

  const idRaw = get("x-installation-id");
  const idPresent = idRaw !== null && idRaw !== undefined && idRaw !== "";
  const idOk = idPresent && isUuidString(idRaw.trim());

  const buildRaw = get("x-app-build");
  const buildPresent = buildRaw !== null && buildRaw !== undefined && buildRaw !== "";
  const buildOk = buildPresent && POSITIVE_INT.test(buildRaw.trim());

  return {
    client,
    installationId: idOk ? idRaw.trim().toLowerCase() : null,
    installationIdInvalid: idPresent && !idOk,
    appBuild: buildOk ? Number(buildRaw.trim()) : null,
    appBuildInvalid: buildPresent && !buildOk,
  };
}

/**
 * Reads session_id from a JWT payload WITHOUT verifying it. Only use on a
 * token that was already validated with auth.getUser(token).
 */
export function sessionIdFromJwt(token: string): string | null {
  if (!looksLikeJwt(token)) return null;
  try {
    const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = payload + "=".repeat((4 - (payload.length % 4)) % 4);
    const json = JSON.parse(atob(padded)) as { session_id?: unknown };
    return typeof json.session_id === "string" && isUuidString(json.session_id)
      ? json.session_id
      : null;
  } catch {
    return null;
  }
}
