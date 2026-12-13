// ============================================================
// App gate — server side of the version gate and device revocation
// ============================================================
//
// Called by getAdminSession()/getPortalSession() for Bearer requests:
//   - 426 app_update_required when X-App-Build is below the minimum version
//   - unauthenticated when this exact session was revoked in app_devices
//     (fallback when revoke_auth_session could not delete the auth session).
//     Matched by the token's session id (app_devices.auth_session_id), not by
//     the client-supplied X-Installation-Id.
//
// FAILS OPEN: if the tables are missing (migration not applied) or a query
// fails, the request is allowed. Authentication itself already succeeded.
// The pure rules live in releases.ts.
//
// ============================================================
import { getAdminClient } from "@/lib/supabase/admin";
import type { RequestAuth } from "@/lib/auth/request-user";
import { buildAppConfig, decideGate, isRequestRevoked, type AppConfig, type GateDecision, type ReleaseRow } from "./releases";

const CONFIG_TTL_MS = 60_000;
let cached: { at: number; config: AppConfig } | null = null;

const RELEASE_COLUMNS = "version_name, version_code, download_url, release_notes, is_mandatory, published_at, withdrawn_at";

/** Latest and minimum release, cached for 60 s per server instance. Null when unreadable. */
export async function loadAppConfig(now = Date.now()): Promise<AppConfig | null> {
  if (cached && now - cached.at < CONFIG_TTL_MS) return cached.config;
  const db = getAdminClient();
  if (!db) return null;
  try {
    // Two single-row queries: the newest release, and the newest mandatory one
    // (the minimum), however many non-mandatory releases came after it.
    const [latest, mandatory] = await Promise.all([
      db.from("app_releases").select(RELEASE_COLUMNS).is("withdrawn_at", null).order("version_code", { ascending: false }).limit(1),
      db
        .from("app_releases")
        .select(RELEASE_COLUMNS)
        .is("withdrawn_at", null)
        .eq("is_mandatory", true)
        .order("version_code", { ascending: false })
        .limit(1),
    ]);
    if (latest.error || mandatory.error) return null;
    const config = buildAppConfig([...(latest.data ?? []), ...(mandatory.data ?? [])] as ReleaseRow[]);
    cached = { at: now, config };
    return config;
  } catch {
    return null;
  }
}

/** Drops the cached release list (used by tests and after a publish through the API). */
export function resetAppConfigCache(): void {
  cached = null;
}

export async function checkAppGate(auth: RequestAuth, userId: string): Promise<GateDecision> {
  if (auth.mode !== "bearer") return "ok";
  try {
    let minimum: number | null = null;
    if (auth.appBuild !== null) {
      minimum = (await loadAppConfig())?.minimumVersionCode ?? null;
    }
    let revoked = false;
    const db = getAdminClient();
    if (db) {
      // A failed lookup counts as "not revoked" (fail open, see above).
      revoked = await isRequestRevoked(auth, {
        async devicesForSession(sessionId) {
          const { data, error } = await db
            .from("app_devices")
            .select("revoked_at, auth_session_id")
            .eq("user_id", userId)
            .eq("auth_session_id", sessionId)
            .not("revoked_at", "is", null)
            .limit(1);
          return error ? [] : data ?? [];
        },
        async deviceForInstallation(installationId) {
          const { data, error } = await db
            .from("app_devices")
            .select("revoked_at, auth_session_id")
            .eq("user_id", userId)
            .eq("installation_id", installationId)
            .maybeSingle();
          return error ? null : data;
        },
      });
    }
    return decideGate({ appBuild: auth.appBuild, minimumVersionCode: minimum, sessionRevoked: revoked });
  } catch {
    return "ok";
  }
}
