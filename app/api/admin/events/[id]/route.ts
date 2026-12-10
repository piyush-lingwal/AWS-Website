// ============================================================
// PUT /api/admin/events/[id]  — Update an event
// GET /api/admin/events/[id]  — Get a single event
// ============================================================

import { requireAdmin } from "@/lib/auth/require-admin";
import { recordAudit } from "@/lib/audit/record";
import { notifyEvent, actorLabel } from "@/lib/notifications/server";
import { NextRequest, NextResponse } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { isMissingColumnError, THEME_MIGRATION_HINT } from "@/lib/certificates/event-theme";
import {
  DEFAULT_CERTIFICATE_THEME,
  THEME_CONSTRAINT_HINT,
  isThemeConstraintError,
  validateCertificateTheme,
} from "@/lib/certificates/theme";
import { validateEventEndDate } from "@/lib/certificates/event-date";
import type { ApiResponse, DbEvent, AdminEventRequest } from "@/types/certificate";

/**
 * GET: Returns a single event by ID.
 */
export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;

  const supabase = getAdminClient();
  if (!supabase) {
    return NextResponse.json(
      { success: false, error: "Database not configured." } satisfies ApiResponse,
      { status: 500 }
    );
  }

  const { id } = await context.params;

  const { data, error } = await supabase
    .from("events")
    .select("*")
    .eq("id", id)
    .single();

  if (error || !data) {
    return NextResponse.json(
      { success: false, error: "Event not found." } satisfies ApiResponse,
      { status: 404 }
    );
  }

  return NextResponse.json({ success: true, data } satisfies ApiResponse<DbEvent>);
}

/**
 * PUT: Updates an existing event. Optionally sets it as the active portal event.
 */
export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;

  const supabase = getAdminClient();
  if (!supabase) {
    return NextResponse.json(
      { success: false, error: "Database not configured." } satisfies ApiResponse,
      { status: 500 }
    );
  }

  const { id } = await context.params;

  let body: Partial<AdminEventRequest>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { success: false, error: "Invalid JSON body." } satisfies ApiResponse,
      { status: 400 }
    );
  }

  // Build update payload — only include fields that were provided
  const updatePayload: Record<string, unknown> = {};
  if (body.name !== undefined) updatePayload.name = body.name.trim();
  if (body.description !== undefined) updatePayload.description = body.description?.trim() || null;
  if (body.isTBA) {
    updatePayload.event_date = null;
    updatePayload.event_end_date = null; // a TBA event has no range
    updatePayload.event_timing = null;
  } else {
    if (body.eventDate !== undefined) updatePayload.event_date = body.eventDate ? body.eventDate.trim() : null;
    if (body.eventTiming !== undefined) updatePayload.event_timing = body.eventTiming ? body.eventTiming.trim() : null;

    if (body.eventEndDate !== undefined) {
      // Validate against the start being saved, or the event's current start if start is untouched.
      let startForCheck = body.eventDate;
      if (startForCheck === undefined) {
        const { data: current } = await supabase.from("events").select("event_date").eq("id", id).maybeSingle();
        startForCheck = current?.event_date ?? null;
      }
      const end = validateEventEndDate(body.eventEndDate, startForCheck);
      if (!end.ok) {
        return NextResponse.json(
          { success: false, error: "Validation failed.", data: { eventEndDate: end.error } } satisfies ApiResponse,
          { status: 400 }
        );
      }
      updatePayload.event_end_date = end.value;
    }
  }
  if (body.speakerName !== undefined) updatePayload.speaker_name = body.speakerName?.trim() || null;
  if (body.attendanceOpen !== undefined) updatePayload.attendance_open = body.attendanceOpen;
  if (body.eventType !== undefined) updatePayload.event_type = body.eventType?.trim() || null;

  let requestedTheme: ReturnType<typeof validateCertificateTheme> | null = null;
  if (body.certificateTheme !== undefined) {
    requestedTheme = validateCertificateTheme(body.certificateTheme);
    if (!requestedTheme.ok) {
      return NextResponse.json(
        { success: false, error: "Validation failed.", data: { certificateTheme: requestedTheme.error } } satisfies ApiResponse,
        { status: 400 }
      );
    }
    updatePayload.certificate_theme = requestedTheme.value;
  }

  if (Object.keys(updatePayload).length === 0 && !body.setAsActive) {
    return NextResponse.json(
      { success: false, error: "No fields to update." } satisfies ApiResponse,
      { status: 400 }
    );
  }

  // ── Update event ──────────────────────────────────────────
  let updatedEvent: DbEvent | null = null;

  if (Object.keys(updatePayload).length > 0) {
    let { data, error: updateError } = await supabase
      .from("events")
      .update(updatePayload)
      .eq("id", id)
      .select("*")
      .single();

    // The certificate_theme migration has not been applied yet. Saving the default
    // colour without the column changes nothing; any other colour must not be dropped silently.
    if (updateError && isMissingColumnError(updateError, "certificate_theme")) {
      if (requestedTheme?.ok && requestedTheme.value !== DEFAULT_CERTIFICATE_THEME) {
        return NextResponse.json(
          { success: false, error: THEME_MIGRATION_HINT } satisfies ApiResponse,
          { status: 409 }
        );
      }
      delete updatePayload.certificate_theme;
      if (Object.keys(updatePayload).length > 0) {
        const retry = await supabase
          .from("events")
          .update(updatePayload)
          .eq("id", id)
          .select("*")
          .single();
        data = retry.data;
        updateError = retry.error;
      } else {
        updateError = null;
      }
    }

    // The database's theme constraint does not list this template yet (newer migration not applied).
    if (isThemeConstraintError(updateError)) {
      return NextResponse.json(
        { success: false, error: THEME_CONSTRAINT_HINT } satisfies ApiResponse,
        { status: 409 }
      );
    }

    // The event_end_date migration may not be applied yet. The field is optional,
    // so drop it and retry rather than failing the whole update.
    if (updateError && isMissingColumnError(updateError, "event_end_date")) {
      delete updatePayload.event_end_date;
      if (Object.keys(updatePayload).length > 0) {
        const retry = await supabase.from("events").update(updatePayload).eq("id", id).select("*").single();
        data = retry.data;
        updateError = retry.error;
      } else {
        updateError = null;
      }
    }

    // If update failed because 'event_type' column does not exist yet in database schema cache
    if (updateError && (updateError.code === "PGRST204" || updateError.message?.includes("event_type"))) {
      const fallbackPayload = { ...updatePayload };
      delete fallbackPayload.event_type;

      if (Object.keys(fallbackPayload).length > 0) {
        const retry = await supabase
          .from("events")
          .update(fallbackPayload)
          .eq("id", id)
          .select("*")
          .single();
        data = retry.data;
        updateError = retry.error;
      } else {
        updateError = null;
      }
    }

    if (updateError) {
      console.error("[API/admin/events/[id]] Update error:", updateError);
      return NextResponse.json(
        { success: false, error: updateError.message || "Failed to update event." } satisfies ApiResponse,
        { status: 500 }
      );
    }
    updatedEvent = data;
    if (updatedEvent && body.eventType) {
      updatedEvent.event_type = body.eventType;
    }
  }

  // ── Optionally set as active event ────────────────────────
  if (body.setAsActive) {
    const attendanceEnabled = body.attendanceOpen ?? updatedEvent?.attendance_open ?? false;

    const { error: configError } = await supabase
      .from("portal_config")
      .update({
        active_event_id: id,
        attendance_enabled: attendanceEnabled,
      })
      .not("id", "is", null);

    if (configError) {
      console.error("[API/admin/events/[id]] Portal config update error:", configError);
    }
  }

  // If we only updated portal config, fetch the event for the response
  if (!updatedEvent) {
    const { data } = await supabase.from("events").select("*").eq("id", id).single();
    updatedEvent = data;
  }

  await recordAudit(auth.session, {
    action: "event.update",
    resourceId: id,
    metadata: {
      name: updatedEvent?.name,
      fields: Object.keys(updatePayload),
      setAsActive: Boolean(body.setAsActive),
      ...(body.attendanceOpen !== undefined ? { attendanceOpen: body.attendanceOpen } : {}),
    },
  });
  return NextResponse.json(
    { success: true, data: updatedEvent, message: "Event updated successfully." } satisfies ApiResponse<DbEvent | null>,
  );
}

/**
 * DELETE: Deletes an event by ID.
 * Automatically cascades to attendance and certificates in database.
 * If this was the active event, resets portal_config.
 */
export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdmin();
  if (!auth.ok) return auth.response;

  const supabase = getAdminClient();
  if (!supabase) {
    return NextResponse.json(
      { success: false, error: "Database not configured." } satisfies ApiResponse,
      { status: 500 }
    );
  }

  const { id } = await context.params;

  // 1. Check if event exists
  const { data: existingEvent, error: fetchError } = await supabase
    .from("events")
    .select("id, name")
    .eq("id", id)
    .single();

  if (fetchError || !existingEvent) {
    return NextResponse.json(
      { success: false, error: "Event not found." } satisfies ApiResponse,
      { status: 404 }
    );
  }

  // 2. If it is the active portal event, reset portal_config
  const { data: config } = await supabase
    .from("portal_config")
    .select("id, active_event_id")
    .single();

  if (config?.active_event_id === id) {
    await supabase
      .from("portal_config")
      .update({
        active_event_id: null,
        attendance_enabled: false,
      })
      .eq("id", config.id);
  }

  // 3. Delete the event (cascades to attendance and certificates)
  const { error: deleteError } = await supabase
    .from("events")
    .delete()
    .eq("id", id);

  if (deleteError) {
    console.error("[API/admin/events/[id]] Delete error:", deleteError);
    return NextResponse.json(
      { success: false, error: "Failed to delete event: " + deleteError.message } satisfies ApiResponse,
      { status: 500 }
    );
  }

  await recordAudit(auth.session, {
    action: "event.delete",
    resourceId: id,
    metadata: { name: existingEvent.name },
  });
  await notifyEvent({
    type: "event_deleted",
    actorId: auth.session.user.id,
    params: { actor: actorLabel(auth.session), eventName: existingEvent.name },
  });
  return NextResponse.json({
    success: true,
    message: `Event "${existingEvent.name}" deleted successfully.`,
  } satisfies ApiResponse);
}

