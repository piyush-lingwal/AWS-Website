// ============================================================
// POST /api/cron/notifications   — hourly push housekeeping (secret-protected)
// ============================================================
//
//   Authorization: Bearer <CRON_SECRET>      (>= 32 chars, else this route is OFF)
//   ?dryRun=1                                 report only, change nothing
//   ?limit=200                                rows per step (max 1000)
//
// Retries pending push sends (3 attempts), reads Expo receipts 15+ minutes
// after sending (DeviceNotRegistered clears the token), deletes notifications
// older than 90 days and push deliveries older than 7 days.
//
// Called hourly by .github/workflows/notifications.yml.
//
// ============================================================
import { NextRequest, NextResponse } from "next/server";
import { checkCronAuth } from "@/lib/auth/cron-auth";
import { runPushCron } from "@/lib/notifications/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: NextRequest) {
  const auth = checkCronAuth(request.headers.get("authorization"), process.env.CRON_SECRET);
  if (auth === "disabled") {
    // 404, not 403: do not advertise a job that is switched off.
    return NextResponse.json({ success: false, error: "Not found." }, { status: 404, headers: NO_STORE });
  }
  if (auth !== "ok") {
    return NextResponse.json({ success: false, error: "Unauthorized." }, { status: 401, headers: NO_STORE });
  }

  const params = request.nextUrl.searchParams;
  const dryRun = params.get("dryRun") === "1";
  const limitParam = Number.parseInt(params.get("limit") ?? "", 10);
  const limit = Number.isInteger(limitParam) && limitParam > 0 ? limitParam : undefined;

  try {
    const report = await runPushCron({ dryRun, limit });
    console.log("[notifications-cron]", JSON.stringify(report));
    return NextResponse.json({ success: true, report }, { headers: NO_STORE });
  } catch (err) {
    console.error("[notifications-cron] failed:", err);
    return NextResponse.json({ success: false, error: "Notification job failed." }, { status: 500, headers: NO_STORE });
  }
}