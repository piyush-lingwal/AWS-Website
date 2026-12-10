// ============================================================
// GET /api/app/config — PUBLIC (the app reads it before sign-in)
// ============================================================
//
// Latest and minimum app version, cached for 60 s. No user data. Exempt from
// the version gate on purpose: an outdated app needs it to find the download.
// Listed in tests/auth/route-guards.test.ts as the only public app route.
//
// ============================================================
import { NextResponse } from "next/server";
import type { ApiResponse } from "@/types/certificate";
import { loadAppConfig } from "@/lib/app/gate";
import type { AppConfig } from "@/lib/app/releases";

export const dynamic = "force-dynamic";

export async function GET() {
  // Missing table or database trouble: report "no release information" rather than an error.
  const config: AppConfig = (await loadAppConfig()) ?? { latest: null, minimumVersionCode: null };
  return NextResponse.json({ success: true, data: config } satisfies ApiResponse<AppConfig>, {
    headers: { "Cache-Control": "public, max-age=60, s-maxage=60" },
  });
}