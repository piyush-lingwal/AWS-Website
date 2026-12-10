// ============================================================
// Admin authorization — the ONE place that decides "is this an admin?"
// ============================================================
//
// Why this exists:
//   - Routes under /api/admin/* use the Supabase SERVICE-ROLE client, which
//     bypasses Row Level Security. RLS cannot protect them, so every handler
//     must authorize the caller itself, on the server, before touching data.
//   - Being signed in is NOT enough. Admin status comes from the
//     public.admin_users table (written only by trusted server code).
//   - We never read user_metadata for roles: signed-in users can edit their
//     own user_metadata, so it is not a trustworthy source of authority.
//
// Usage in a route handler (first lines of the handler):
//
//   const auth = await requireAdmin();
//   if (!auth.ok) return auth.response;
//
// Usage in a server component / layout:
//
//   const result = await getAdminSession();
//
// ============================================================

import { NextResponse } from "next/server";
import type { User } from "@supabase/supabase-js";
import { resolveCurrentRequestUser } from "./request-identity";
import type { RequestAuth } from "./request-user";
import { getAdminClient } from "@/lib/supabase/admin";
import { checkAppGate } from "@/lib/app/gate";
import type { ApiResponse } from "@/types/certificate";

export type AdminRole = "super_admin" | "admin";

export interface AdminSession {
  user: User;
  role: AdminRole;
  /** How the caller authenticated (cookie = website, bearer = Android app). */
  auth: RequestAuth;
}

export type AdminFailure = "unauthenticated" | "forbidden" | "misconfigured" | "update_required";

export interface GuardOptions {
  /**
   * Skip the app version gate and the revoked-device check. Only the config
   * endpoint (which has no guard) and device sign-out may do this: an app that
   * is too old, or was signed out remotely, must still be able to sign out.
   */
  skipAppGate?: boolean;
}

export type AdminLookup =
  | { ok: true; session: AdminSession }
  | { ok: false; reason: AdminFailure };

/**
 * Resolves the current cookie session to an admin, or says why not.
 * Fails CLOSED: any unexpected problem means "not an admin".
 */
export async function getAdminSession(options: GuardOptions = {}): Promise<AdminLookup> {
  // Bearer token (app) or cookie session (website), validated with the Auth server.
  // A malformed Bearer is unauthenticated even if cookies exist.
  const resolved = await resolveCurrentRequestUser();
  if (!resolved.ok) {
    return { ok: false, reason: "unauthenticated" };
  }
  const { user, auth } = resolved;
  if (!options.skipAppGate) {
    const gate = await checkAppGate(auth, user.id);
    if (gate === "revoked") return { ok: false, reason: "unauthenticated" };
    if (gate === "update_required") return { ok: false, reason: "update_required" };
  }

  const db = getAdminClient();
  if (!db) {
    console.error("[auth] Supabase admin client is not configured.");
    return { ok: false, reason: "misconfigured" };
  }

  const { data, error: lookupError } = await db
    .from("admin_users")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();

  if (lookupError) {
    // Most likely cause: the admin_users migration has not been applied yet.
    console.error("[auth] admin_users lookup failed:", lookupError.message);
    return { ok: false, reason: "misconfigured" };
  }

  // Only an explicit admin_users row grants admin access. Media-team accounts
  // live in public.media_members and use requireRole() (require-role.ts).
  const role = data?.role;
  if (role !== "super_admin" && role !== "admin") {
    return { ok: false, reason: "forbidden" };
  }

  return { ok: true, session: { user, role, auth } };
}

export const FAILURE_RESPONSES: Record<AdminFailure, { status: number; error: string; code?: string }> = {
  unauthenticated: { status: 401, error: "Authentication required." },
  forbidden: { status: 403, error: "You do not have permission to do this." },
  misconfigured: { status: 500, error: "Server configuration error." },
  update_required: { status: 426, error: "Please update the SBG Admin app to continue.", code: "app_update_required" },
};

/** JSON body for a guard failure (adds `code` when the failure has one). */
export function failureBody(reason: AdminFailure): ApiResponse & { code?: string } {
  const { error, code } = FAILURE_RESPONSES[reason];
  return code ? { success: false, error, code } : { success: false, error };
}

/**
 * Guard for API route handlers. Returns the admin session, or a ready-made
 * JSON error response the handler should return immediately.
 */
export async function requireAdmin(options: GuardOptions = {}): Promise<
  { ok: true; session: AdminSession } | { ok: false; response: NextResponse }
> {
  const result = await getAdminSession();
  if (result.ok) return result;

  const { status } = FAILURE_RESPONSES[result.reason];
  return {
    ok: false,
    response: NextResponse.json(failureBody(result.reason), { status }),
  };
}
