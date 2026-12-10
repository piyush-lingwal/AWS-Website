// ============================================================
// Registration state — PURE logic (no framework or Node imports)
// ============================================================
//
// One place decides whether registrations are upcoming, open or closed:
//
//   statusMode  "open" | "closed" | "upcoming"   a manual override (the admin switch sets open/closed)
//               "auto"                            follow the dates:
//                                                   before start -> upcoming
//                                                   start..end   -> open
//                                                   AFTER END    -> closed
//
// Dates are written DD-MM-YYYY or DD-MM-YYYY HH:mm:ss (local time of the server),
// or any ISO string. In auto mode, dates that cannot be read mean "closed".
//
// The settings live in public.site_config (key recruitment_status) and are
// loaded by lib/recruitment/server.ts; the env var NEXT_PUBLIC_RECRUITMENT_STATUS
// is only the fallback when the row is missing.
//
// Tested by tests/recruitment/resolve.test.ts.
//
// ============================================================
export type RecruitmentStatusMode = "auto" | "upcoming" | "open" | "closed";
export type RecruitmentStatus = "upcoming" | "open" | "closed";

export interface RecruitmentSettings {
  statusMode: RecruitmentStatusMode;
  registrationStartDate: string;
  registrationEndDate: string;
}

const MODES: readonly RecruitmentStatusMode[] = ["auto", "upcoming", "open", "closed"];

export function isRecruitmentMode(value: unknown): value is RecruitmentStatusMode {
  return typeof value === "string" && (MODES as readonly string[]).includes(value);
}

/** Same rules lib/recruitment.ts has always had; an unreadable value gives "now". */
export function parseDateString(dateStr: string): Date {
  if (!dateStr) return new Date();
  const trimmed = dateStr.trim();
  const ddmmyyyy = trimmed.match(/^(\d{2})-(\d{2})-(\d{4})(?:\s+(\d{2}):(\d{2}):(\d{2}))?$/);
  if (ddmmyyyy) {
    return new Date(
      parseInt(ddmmyyyy[3], 10),
      parseInt(ddmmyyyy[2], 10) - 1,
      parseInt(ddmmyyyy[1], 10),
      ddmmyyyy[4] ? parseInt(ddmmyyyy[4], 10) : 0,
      ddmmyyyy[5] ? parseInt(ddmmyyyy[5], 10) : 0,
      ddmmyyyy[6] ? parseInt(ddmmyyyy[6], 10) : 0
    );
  }
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

/** Strict version: null when the text is not a date. */
export function parseRecruitmentDate(dateStr: string): Date | null {
  const trimmed = (dateStr ?? "").trim();
  if (!trimmed) return null;
  const ddmmyyyy = trimmed.match(/^(\d{2})-(\d{2})-(\d{4})(?:\s+(\d{2}):(\d{2}):(\d{2}))?$/);
  if (ddmmyyyy) {
    const d = new Date(
      parseInt(ddmmyyyy[3], 10),
      parseInt(ddmmyyyy[2], 10) - 1,
      parseInt(ddmmyyyy[1], 10),
      ddmmyyyy[4] ? parseInt(ddmmyyyy[4], 10) : 0,
      ddmmyyyy[5] ? parseInt(ddmmyyyy[5], 10) : 0,
      ddmmyyyy[6] ? parseInt(ddmmyyyy[6], 10) : 0
    );
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function resolveRecruitmentStatus(settings: RecruitmentSettings, now: Date = new Date()): RecruitmentStatus {
  if (settings.statusMode === "open" || settings.statusMode === "closed" || settings.statusMode === "upcoming") {
    return settings.statusMode;
  }
  const start = parseRecruitmentDate(settings.registrationStartDate);
  const end = parseRecruitmentDate(settings.registrationEndDate);
  if (!start || !end) return "closed";
  const t = now.getTime();
  if (t < start.getTime()) return "upcoming";
  if (t <= end.getTime()) return "open";
  return "closed";
}

/** Reads the stored JSON (snake_case). Anything missing or invalid falls back field by field. */
export function normalizeSettings(raw: unknown, fallback: RecruitmentSettings): RecruitmentSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...fallback };
  const r = raw as Record<string, unknown>;
  const mode = typeof r.status_mode === "string" ? r.status_mode.trim().toLowerCase() : "";
  const start = typeof r.registration_start_date === "string" && r.registration_start_date.trim() ? r.registration_start_date.trim() : fallback.registrationStartDate;
  const end = typeof r.registration_end_date === "string" && r.registration_end_date.trim() ? r.registration_end_date.trim() : fallback.registrationEndDate;
  return {
    statusMode: isRecruitmentMode(mode) ? mode : fallback.statusMode,
    registrationStartDate: start,
    registrationEndDate: end,
  };
}

/** The JSON stored in site_config.value (the shape /api/recruitment-status has always read). */
export function toStoredValue(settings: RecruitmentSettings): Record<string, string> {
  return {
    status_mode: settings.statusMode,
    registration_start_date: settings.registrationStartDate,
    registration_end_date: settings.registrationEndDate,
  };
}

export type Validation<T> = { ok: true; value: T } | { ok: false; error: string };

export interface RegistrationUpdate {
  statusMode?: RecruitmentStatusMode;
  registrationStartDate?: string;
  registrationEndDate?: string;
}

/** Body of PUT /api/admin/registration-status. At least one field is required. */
export function validateRegistrationUpdate(body: unknown): Validation<RegistrationUpdate> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Invalid request body." };
  }
  const b = body as Record<string, unknown>;
  const out: RegistrationUpdate = {};
  if (b.statusMode !== undefined) {
    if (!isRecruitmentMode(b.statusMode)) return { ok: false, error: "statusMode must be open, closed, upcoming or auto." };
    out.statusMode = b.statusMode;
  }
  for (const [key, label] of [
    ["registrationStartDate", "start date"],
    ["registrationEndDate", "end date"],
  ] as const) {
    if (b[key] === undefined) continue;
    if (typeof b[key] !== "string" || !parseRecruitmentDate(b[key] as string) || (b[key] as string).length > 40) {
      return { ok: false, error: `The registration ${label} must look like 31-03-2026 or 31-03-2026 23:59:59.` };
    }
    out[key] = (b[key] as string).trim();
  }
  if (Object.keys(out).length === 0) return { ok: false, error: "Nothing to update." };
  if (out.registrationStartDate && out.registrationEndDate) {
    if (parseRecruitmentDate(out.registrationStartDate)!.getTime() > parseRecruitmentDate(out.registrationEndDate)!.getTime()) {
      return { ok: false, error: "The registration start date must be before the end date." };
    }
  }
  return { ok: true, value: out };
}