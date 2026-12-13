// ============================================================
// App releases and the version gate — PURE logic (no framework or Node imports)
// ============================================================
//
// public.app_releases holds one row per published APK. Rules:
//   latest  = the highest version_code that is not withdrawn
//   minimum = the highest version_code that is mandatory and not withdrawn
// A Bearer request from a build below the minimum is answered with 426
// (code app_update_required). Requests without X-App-Build are never gated.
//
// Tested by tests/app/releases.test.ts. Used by lib/app/gate.ts, the
// /api/app/config route and scripts/publish-app-release.mjs.
//
// ============================================================
export const MAX_RELEASE_NOTES = 2000;
export const MAX_VERSION_NAME = 40;

export interface ReleaseRow {
  version_name: string;
  version_code: number;
  download_url: string;
  release_notes: string | null;
  is_mandatory: boolean;
  published_at: string;
  withdrawn_at: string | null;
}

export interface ReleaseInfo {
  versionName: string;
  versionCode: number;
  downloadUrl: string;
  releaseNotes: string;
  isMandatory: boolean;
  publishedAt: string;
}

export interface AppConfig {
  latest: ReleaseInfo | null;
  /** Lowest version_code still allowed to talk to the API, or null when nothing is mandatory. */
  minimumVersionCode: number | null;
}

function active(rows: readonly ReleaseRow[]): ReleaseRow[] {
  return rows.filter((r) => !r.withdrawn_at && Number.isInteger(r.version_code) && r.version_code > 0);
}

function byCodeDesc(a: ReleaseRow, b: ReleaseRow): number {
  return b.version_code - a.version_code;
}

export function toReleaseInfo(row: ReleaseRow): ReleaseInfo {
  return {
    versionName: row.version_name,
    versionCode: row.version_code,
    downloadUrl: row.download_url,
    releaseNotes: row.release_notes ?? "",
    isMandatory: row.is_mandatory,
    publishedAt: row.published_at,
  };
}

export function pickLatest(rows: readonly ReleaseRow[]): ReleaseRow | null {
  return [...active(rows)].sort(byCodeDesc)[0] ?? null;
}

export function pickMinimumVersionCode(rows: readonly ReleaseRow[]): number | null {
  const top = [...active(rows)].filter((r) => r.is_mandatory).sort(byCodeDesc)[0];
  return top ? top.version_code : null;
}

export function buildAppConfig(rows: readonly ReleaseRow[]): AppConfig {
  const latest = pickLatest(rows);
  return { latest: latest ? toReleaseInfo(latest) : null, minimumVersionCode: pickMinimumVersionCode(rows) };
}

export type GateDecision = "ok" | "update_required" | "revoked";

export interface GateInput {
  /** X-App-Build; null when the header is absent or malformed. */
  appBuild: number | null;
  minimumVersionCode: number | null;
  /** True when this exact session was signed out by the owner or a super admin. */
  sessionRevoked: boolean;
}

/** Revocation wins over an update prompt: a revoked session may not call anything. */
export function decideGate(input: GateInput): GateDecision {
  if (input.sessionRevoked) return "revoked";
  if (input.appBuild !== null && input.minimumVersionCode !== null && input.appBuild < input.minimumVersionCode) {
    return "update_required";
  }
  return "ok";
}

/** True when this device has a revoked row whose recorded session is the one now in use. */
export function isSessionRevoked(
  device: { revoked_at: string | null; auth_session_id: string | null } | null | undefined,
  currentSessionId: string | null
): boolean {
  if (!device || !device.revoked_at) return false;
  // A fresh sign-in on a revoked installation has a new session id and must be allowed.
  if (device.auth_session_id && currentSessionId && device.auth_session_id !== currentSessionId) return false;
  return true;
}

type DeviceRevocation = { revoked_at: string | null; auth_session_id: string | null };

export interface RevocationLookups {
  /** This user's app_devices rows whose auth_session_id is `sessionId`. */
  devicesForSession: (sessionId: string) => Promise<DeviceRevocation[]>;
  /** This user's app_devices row for `installationId`, or null. */
  deviceForInstallation: (installationId: string) => Promise<DeviceRevocation | null>;
}

/**
 * True when the request's session was revoked. Keyed by the session id of the
 * validated token, so leaving out or faking X-Installation-Id changes nothing.
 * The installation header is used only when the token carries no session id.
 */
export async function isRequestRevoked(
  auth: { sessionId: string | null; installationId: string | null },
  lookups: RevocationLookups
): Promise<boolean> {
  if (auth.sessionId) {
    const sessionId = auth.sessionId;
    return (await lookups.devicesForSession(sessionId)).some((d) => isSessionRevoked(d, sessionId));
  }
  if (auth.installationId) return isSessionRevoked(await lookups.deviceForInstallation(auth.installationId), null);
  return false;
}

export type Validation<T> = { ok: true; value: T } | { ok: false; error: string };

export interface ReleaseInput {
  versionName: string;
  versionCode: number;
  downloadUrl: string;
  releaseNotes: string;
  isMandatory: boolean;
}

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** Used by scripts/publish-app-release.mjs. Nothing is inserted unless this passes. */
export function validateReleaseInput(raw: {
  versionName?: unknown;
  versionCode?: unknown;
  downloadUrl?: unknown;
  releaseNotes?: unknown;
  isMandatory?: unknown;
}): Validation<ReleaseInput> {
  const versionName = typeof raw.versionName === "string" ? raw.versionName.trim() : "";
  if (!/^[0-9A-Za-z][0-9A-Za-z._+-]{0,39}$/.test(versionName)) {
    return { ok: false, error: "versionName must be 1 to 40 characters such as 1.0.0." };
  }
  const codeRaw = typeof raw.versionCode === "string" ? raw.versionCode.trim() : raw.versionCode;
  const code = typeof codeRaw === "string" && /^[0-9]+$/.test(codeRaw) ? Number(codeRaw) : codeRaw;
  if (typeof code !== "number" || !Number.isInteger(code) || code < 1 || code > 2_100_000_000) {
    return { ok: false, error: "versionCode must be a positive whole number." };
  }
  const urlText = typeof raw.downloadUrl === "string" ? raw.downloadUrl.trim() : "";
  let url: URL | null = null;
  try {
    url = new URL(urlText);
  } catch {
    url = null;
  }
  if (!url || url.protocol !== "https:" || !url.hostname || urlText.length > 500) {
    return { ok: false, error: "downloadUrl must be an https URL (500 characters at most)." };
  }
  const notes = typeof raw.releaseNotes === "string" ? raw.releaseNotes.trim() : "";
  if (notes.length > MAX_RELEASE_NOTES || CONTROL_CHARS.test(notes)) {
    return { ok: false, error: `releaseNotes must be at most ${MAX_RELEASE_NOTES} characters of plain text.` };
  }
  if (raw.isMandatory !== undefined && typeof raw.isMandatory !== "boolean") {
    return { ok: false, error: "isMandatory must be true or false." };
  }
  return {
    ok: true,
    value: { versionName, versionCode: code, downloadUrl: url.toString(), releaseNotes: notes, isMandatory: raw.isMandatory === true },
  };
}
