// ============================================================
// Request identity — PURE logic with injected dependencies
// ============================================================
//
// Decides which credential identifies the caller:
//   - a valid Bearer header  => validate it with the Auth server (stateless client)
//   - a malformed/invalid Bearer header => unauthenticated, EVEN IF cookies exist
//   - no Authorization header => the existing cookie session
//
// The caller (require-admin.ts / require-role.ts) supplies the real Supabase
// calls through `deps`, so this file stays free of framework imports and can
// be tested with node --test.
//
// ============================================================
import { parseAuthorization, parseClientHeaders, sessionIdFromJwt, type ClientKind } from "./bearer.ts";

export interface RequestAuth {
  mode: "cookie" | "bearer";
  accessToken: string | null;
  sessionId: string | null;
  client: ClientKind;
  installationId: string | null;
  appBuild: number | null;
}

export interface ResolveDeps<U> {
  /** Raw Authorization header, or null when absent. */
  authorization: string | null;
  /** Header lookup (case-insensitive). */
  header: (name: string) => string | null | undefined;
  /** auth.getUser(token) on a stateless client. Return null when invalid. */
  getUserForToken: (token: string) => Promise<U | null>;
  /** Cookie session: user validated with the Auth server, plus its access token. */
  getCookieSession: () => Promise<{ user: U; accessToken: string | null } | null>;
}

export type ResolvedRequestUser<U> =
  | { ok: true; user: U; auth: RequestAuth }
  | { ok: false };

export async function resolveRequestUser<U>(deps: ResolveDeps<U>): Promise<ResolvedRequestUser<U>> {
  const headers = parseClientHeaders(deps.header);
  const parsed = parseAuthorization(deps.authorization);

  if (parsed.kind === "invalid") return { ok: false };

  if (parsed.kind === "bearer") {
    let user: U | null = null;
    try {
      user = await deps.getUserForToken(parsed.token);
    } catch {
      user = null;
    }
    if (!user) return { ok: false };
    return {
      ok: true,
      user,
      auth: {
        mode: "bearer",
        accessToken: parsed.token,
        sessionId: sessionIdFromJwt(parsed.token),
        client: headers.client,
        installationId: headers.installationId,
        appBuild: headers.appBuild,
      },
    };
  }

  let cookie: { user: U; accessToken: string | null } | null = null;
  try {
    cookie = await deps.getCookieSession();
  } catch {
    cookie = null;
  }
  if (!cookie) return { ok: false };
  return {
    ok: true,
    user: cookie.user,
    auth: {
      mode: "cookie",
      accessToken: cookie.accessToken,
      sessionId: cookie.accessToken ? sessionIdFromJwt(cookie.accessToken) : null,
      // Cookie callers are the website, whatever they claim.
      client: "web",
      installationId: null,
      appBuild: null,
    },
  };
}
