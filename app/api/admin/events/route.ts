// ============================================================
// GET  /api/admin/events      — List all events
// POST /api/admin/events      — Create a new event
// ============================================================

import { requireAdmin } from "@/lib/auth/require-admin";
import { recordAudit } from "@/lib/audit/record";
import { NextRequest, NextResponse } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { isMissingColumnError, THEME_MIGRATION_HINT } from "@/lib/certificates/event-theme";
import {
  DEFAULT_CERTIFICATE_THEME,
  THEME_CONSTRAINT_HINT,
  isThemeConstraintError,
  validateCertificateTheme,
  type CertificateTheme,
} from "@/lib/certificates/theme";
import { validateEventEndDate } from "@/lib/certificates/event-date";
import { getEventCoverSlots } from "@/lib/media/admin-data";
import type { ApiResponse, DbEvent, AdminEventRequest } from "@/types/certificate";

/**
 * GET: Returns all events, ordered by event_date descending.
 */
export async function GET() {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;

  const supabase = getAdminClient();
  if (!supabase) {
    return NextResponse.json(
      { success: false, error: "Database not configured." } satisfies ApiResponse,
      { status: 500 }
    );
  }

  const { data, error } = await supabase
    .from("events")
    .select("*")
    .order("event_date", { ascending: false });

  if (error) {
    console.error("[API/admin/events] List error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch events." } satisfies ApiResponse,
      { status: 500 }
    );
  }

  const rows = (data ?? []) as DbEvent[];
  const covers = await getEventCoverSlots(rows.map((r) => r.id));
  const withCovers: DbEvent[] = rows.map((r) => {
    const cover = covers.get(r.id);
    return {
      ...r,
      cover_url: cover?.url ?? null,
      cover_id: cover?.id ?? null,
      cover_status: cover?.status ?? null,
    };
  });

  return NextResponse.json({ success: true, data: withCovers } satisfies ApiResponse<DbEvent[]>);
}

/**
 * POST: Creates a new event. Optionally sets it as the active portal event.
 */
export async function POST(request: NextRequest) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;

  const supabase = getAdminClient();
  if (!supabase) {
    return NextResponse.json(
      { success: false, error: "Database not configured." } satisfies ApiResponse,
      { status: 500 }
    );
  }

  let body: AdminEventRequest;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { success: false, error: "Invalid JSON body." } satisfies ApiResponse,
      { status: 400 }
    );
  }

  // ── Validate ──────────────────────────────────────────────
  const errors: Record<string, string> = {};
  if (!body.name?.trim()) errors.name = "Event name is required.";
  const isTBA = Boolean(body.isTBA || (!body.eventDate && !body.eventTiming));
  if (!isTBA) {
    if (!body.eventDate?.trim()) errors.eventDate = "Event date is required.";
    if (!body.eventTiming?.trim()) errors.eventTiming = "Event timing is required.";
  }

  let requestedTheme: CertificateTheme | undefined;
  if (body.certificateTheme !== undefined) {
    const theme = validateCertificateTheme(body.certificateTheme);
    if (theme.ok) requestedTheme = theme.value;
    else errors.certificateTheme = theme.error;
  }

  // An end date is only meaningful on a dated (non-TBA) event.
  let endDate: string | null = null;
  if (!isTBA) {
    const end = validateEventEndDate(body.eventEndDate, body.eventDate);
    if (end.ok) endDate = end.value;
    else errors.eventEndDate = end.error;
  }

  if (Object.keys(errors).length > 0) {
    return NextResponse.json(
      { success: false, error: "Validation failed.", data: errors } satisfies ApiResponse,
      { status: 400 }
    );
  }

  // ── Insert event ──────────────────────────────────────────
  const insertPayload: Record<string, unknown> = {
    name: body.name.trim(),
    description: body.description?.trim() || null,
    event_date: isTBA ? null : (body.eventDate?.trim() || null),
    event_end_date: endDate,
    event_timing: isTBA ? null : (body.eventTiming?.trim() || null),
    speaker_name: body.speakerName?.trim() || null,
    attendance_open: body.attendanceOpen ?? false,
    event_type: body.eventType?.trim() || null,
  };
  if (requestedTheme) insertPayload.certificate_theme = requestedTheme;

  let { data: newEvent, error: insertError } = await supabase
    .from("events")
    .insert(insertPayload)
    .select("*")
    .single();

  // The certificate_theme migration has not been applied yet. Saving the default
  // colour without the column changes nothing; any other colour must not be dropped silently.
  if (insertError && isMissingColumnError(insertError, "certificate_theme")) {
    if (requestedTheme && requestedTheme !== DEFAULT_CERTIFICATE_THEME) {
      return NextResponse.json(
        { success: false, error: THEME_MIGRATION_HINT } satisfies ApiResponse,
        { status: 409 }
      );
    }
    delete insertPayload.certificate_theme;
    const retry = await supabase.from("events").insert(insertPayload).select("*").single();
    newEvent = retry.data;
    insertError = retry.error;
  }

  // The database's theme constraint does not list this template yet (newer migration not applied).
  if (isThemeConstraintError(insertError)) {
    return NextResponse.json(
      { success: false, error: THEME_CONSTRAINT_HINT } satisfies ApiResponse,
      { status: 409 }
    );
  }

  // The event_end_date migration may not be applied yet. The field is optional,
  // so drop it and retry (a single-day event is the harmless result).
  if (insertError && isMissingColumnError(insertError, "event_end_date")) {
    delete insertPayload.event_end_date;
    const retry = await supabase.from("events").insert(insertPayload).select("*").single();
    newEvent = retry.data;
    insertError = retry.error;
  }

  // If insert failed because 'event_type' column does not exist yet in database schema cache
  if (insertError && (insertError.code === "PGRST204" || insertError.message?.includes("event_type"))) {
    delete insertPayload.event_type;
    const retry = await supabase
      .from("events")
      .insert(insertPayload)
      .select("*")
      .single();
    newEvent = retry.data;
    insertError = retry.error;
  }

  if (insertError) {
    console.error("[API/admin/events] Insert error:", insertError);
    return NextResponse.json(
      { success: false, error: insertError.message || "Failed to create event." } satisfies ApiResponse,
      { status: 500 }
    );
  }

  if (newEvent && body.eventType) {
    (newEvent as any).event_type = body.eventType;
  }

  // ── Optionally set as active event ────────────────────────
  if (body.setAsActive && newEvent) {
    const { error: configError } = await supabase
      .from("portal_config")
      .update({
        active_event_id: newEvent.id,
        attendance_enabled: body.attendanceOpen ?? false,
      })
      .not("id", "is", null); // Update the single row

    if (configError) {
      console.error("[API/admin/events] Portal config update error:", configError);
      // Event was created but config update failed — log but don't fail
    }
  }

  await recordAudit(auth.session, {
    action: "event.create",
    resourceId: newEvent?.id,
    metadata: { name: newEvent?.name ?? insertPayload.name, setAsActive: Boolean(body.setAsActive) },
  });
  return NextResponse.json(
    { success: true, data: newEvent, message: "Event created successfully." } satisfies ApiResponse<DbEvent>,
    { status: 201 }
  );
}
