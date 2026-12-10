// ============================================================
// Small response helpers for the /api/app/* routes (server only)
// ============================================================
import { NextResponse } from "next/server";
import type { ApiResponse } from "@/types/certificate";
import type { RequestAuth } from "@/lib/auth/request-user";
import { parseClientHeaders } from "@/lib/auth/bearer";

const NO_STORE = { "Cache-Control": "no-store" };

export function ok<T>(data: T, init: { status?: number; headers?: Record<string, string> } = {}) {
  return NextResponse.json({ success: true, data } satisfies ApiResponse<T>, {
    status: init.status ?? 200,
    headers: { ...NO_STORE, ...init.headers },
  });
}

export function fail(status: number, error: string, code?: string) {
  return NextResponse.json(code ? { success: false, error, code } : ({ success: false, error } satisfies ApiResponse), {
    status,
    headers: NO_STORE,
  });
}

/**
 * Device routes need a valid X-Installation-Id (UUID) and, when sent, a valid X-App-Build.
 * Returns the installation id or a ready 400 response.
 */
export function requireInstallation(
  auth: RequestAuth,
  request: Request
): { ok: true; installationId: string } | { ok: false; response: NextResponse } {
  const headers = parseClientHeaders((name) => request.headers.get(name));
  if (headers.appBuildInvalid) {
    return { ok: false, response: fail(400, "X-App-Build must be a positive whole number.", "invalid_app_build") };
  }
  const installationId = auth.installationId ?? headers.installationId;
  if (!installationId) {
    return { ok: false, response: fail(400, "X-Installation-Id must be a UUID.", "invalid_installation_id") };
  }
  return { ok: true, installationId };
}
