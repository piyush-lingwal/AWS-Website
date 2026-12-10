// ============================================================
// /api/admin/registration-status — the public registration switch
// ============================================================
//
//   GET  any admin     current state (status, mode, dates, who changed it last)
//   PUT  SUPER ADMIN   { statusMode?, registrationStartDate?, registrationEndDate? }
//                      The app's and the web switch send { statusMode: "open" | "closed" }.
//
// The state lives in public.site_config (key recruitment_status) and is the
// single source for /register, the public pages, the Kio chatbot and both
// admin UIs. See lib/recruitment/server.ts.
//
// ============================================================
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth/require-admin";
import { requireRole } from "@/lib/auth/require-role";
import { SUPER_ADMIN_ONLY } from "@/lib/auth/roles";
import { recordAudit } from "@/lib/audit/record";
import { actorLabel, notifyEvent } from "@/lib/notifications/server";
import { getRecruitmentState, saveRecruitmentSettings } from "@/lib/recruitment/server";
import { validateRegistrationUpdate } from "@/lib/recruitment/resolve";
import type { ApiResponse } from "@/types/certificate";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET() {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;
  const state = await getRecruitmentState();
  return NextResponse.json({ success: true, data: state } satisfies ApiResponse, { headers: NO_STORE });
}

export async function PUT(request: NextRequest) {
  const auth = await requireRole(SUPER_ADMIN_ONLY);
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  const parsed = validateRegistrationUpdate(body);
  if (!parsed.ok) {
    return NextResponse.json({ success: false, error: parsed.error } satisfies ApiResponse, { status: 400 });
  }

  const before = await getRecruitmentState();
  const next = {
    statusMode: parsed.value.statusMode ?? before.statusMode,
    registrationStartDate: parsed.value.registrationStartDate ?? before.registrationStartDate,
    registrationEndDate: parsed.value.registrationEndDate ?? before.registrationEndDate,
  };
  const saveError = await saveRecruitmentSettings(next, auth.session.user.id);
  if (saveError) {
    return NextResponse.json({ success: false, error: saveError } satisfies ApiResponse, { status: 500 });
  }

  const after = await getRecruitmentState();
  await recordAudit(auth.session, {
    action: "registration.update",
    resourceId: "recruitment_status",
    metadata: { from: before.status, to: after.status, statusMode: after.statusMode },
  });
  if (after.status !== before.status) {
    await notifyEvent({
      type: "registration_changed",
      actorId: auth.session.user.id,
      params: { actor: actorLabel(auth.session), state: after.status === "open" ? "on" : after.status === "closed" ? "off" : "upcoming" },
    });
  }
  return NextResponse.json({ success: true, data: after } satisfies ApiResponse, { headers: NO_STORE });
}