// ============================================================
// Applications (sbg_applications) — PURE logic (no framework or Node imports)
// ============================================================
//
// The live table was created by hand, so rows are read defensively: a column
// that does not exist is simply "not there". Known columns come from
// app/api/register/route.ts (full_name, email, phone_number, roll_number,
// resume_url, course, branch, year, wing, date, time) plus the review fields
// added by migration 20261122000004 (review_status, review_note, reviewed_by,
// reviewed_at, resume_path, created_at).
//
// Tested by tests/applications/applications.test.ts.
//
// ============================================================
export const REVIEW_STATUSES = ["new", "shortlisted", "accepted", "rejected"] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];
export const MAX_REVIEW_NOTE = 2000;
export const RESUME_LINK_SECONDS = 600;
export const MAX_SEARCH_LENGTH = 100;

export function isReviewStatus(value: unknown): value is ReviewStatus {
  return typeof value === "string" && (REVIEW_STATUSES as readonly string[]).includes(value);
}

export interface Application {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  rollNumber: string;
  course: string;
  branch: string;
  year: string;
  wing: string;
  hasResume: boolean;
  reviewStatus: ReviewStatus;
  reviewNote: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  submittedAt: string;
}

type Raw = Record<string, unknown>;
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const first = (r: Raw, ...keys: string[]): string => {
  for (const k of keys) {
    const t = text(r[k]);
    if (t) return t;
  }
  return "";
};

/** Where the application was submitted: created_at, else the date and time columns. */
function submittedAt(r: Raw): string {
  const created = text(r.created_at);
  if (created && !Number.isNaN(Date.parse(created))) return new Date(created).toISOString();
  const date = text(r.date);
  if (date) {
    const iso = `${date}T${text(r.time) || "00:00"}`;
    const t = Date.parse(iso);
    if (!Number.isNaN(t)) return new Date(t).toISOString();
  }
  return "";
}

export function rowToApplication(r: Raw): Application {
  const status = text(r.review_status);
  return {
    id: text(r.id),
    fullName: first(r, "full_name", "name"),
    email: first(r, "email", "university_email"),
    phone: first(r, "phone_number", "phone"),
    rollNumber: first(r, "roll_number", "roll_no"),
    course: first(r, "course"),
    branch: first(r, "branch"),
    year: first(r, "year"),
    wing: first(r, "wing"),
    hasResume: !!(first(r, "resume_path") || first(r, "resume_url")),
    reviewStatus: isReviewStatus(status) ? status : "new",
    reviewNote: text(r.review_note),
    reviewedBy: text(r.reviewed_by) || null,
    reviewedAt: text(r.reviewed_at) || null,
    submittedAt: submittedAt(r),
  };
}

/** The id is a uuid or a whole number depending on how the live table was created. */
export function isApplicationId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) || /^[0-9]{1,18}$/.test(value);
}

export type Validation<T> = { ok: true; value: T } | { ok: false; error: string };

export interface ReviewPatch {
  reviewStatus?: ReviewStatus;
  /** Empty string clears the note. */
  reviewNote?: string;
}

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export function validateReviewPatch(body: unknown): Validation<ReviewPatch> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, error: "Invalid request body." };
  const b = body as Record<string, unknown>;
  const patch: ReviewPatch = {};
  if (b.reviewStatus !== undefined) {
    if (!isReviewStatus(b.reviewStatus)) return { ok: false, error: "reviewStatus must be new, shortlisted, accepted or rejected." };
    patch.reviewStatus = b.reviewStatus;
  }
  if (b.reviewNote !== undefined) {
    if (typeof b.reviewNote !== "string") return { ok: false, error: "reviewNote must be text." };
    const note = b.reviewNote.trim();
    if (note.length > MAX_REVIEW_NOTE || CONTROL_CHARS.test(note)) {
      return { ok: false, error: `The note can be at most ${MAX_REVIEW_NOTE} characters of plain text.` };
    }
    patch.reviewNote = note;
  }
  if (patch.reviewStatus === undefined && patch.reviewNote === undefined) return { ok: false, error: "Nothing to update." };
  return { ok: true, value: patch };
}

export interface ListQuery {
  q: string;
  status: ReviewStatus | null;
  wing: string | null;
}

/** Search text for the PostgREST `or` filter: only letters, digits and a few safe marks survive. */
export function cleanSearch(raw: string | null | undefined): string {
  return (raw ?? "")
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N} @._+-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_SEARCH_LENGTH);
}

export function parseListQuery(params: { get: (name: string) => string | null }): Validation<ListQuery> {
  const status = params.get("status");
  if (status && status !== "all" && !isReviewStatus(status)) return { ok: false, error: "Unknown status filter." };
  const wing = cleanSearch(params.get("wing")).slice(0, 60);
  return {
    ok: true,
    value: {
      q: cleanSearch(params.get("q")),
      status: status && status !== "all" ? (status as ReviewStatus) : null,
      wing: wing && wing.toLowerCase() !== "all" ? wing : null,
    },
  };
}

/**
 * Storage path inside the private `resumes` bucket. New rows store resume_path;
 * old rows only have resume_url, which is either the bare path or a signed URL
 * ".../storage/v1/object/sign/resumes/<path>?token=...".
 */
export function resumePathFromUrl(url: string | null | undefined): string | null {
  const value = (url ?? "").trim();
  if (!value) return null;
  if (!/^https?:\/\//i.test(value)) return value.replace(/^\/+/, "") || null;
  try {
    const u = new URL(value);
    const m = u.pathname.match(/\/storage\/v1\/object\/(?:sign|public|authenticated)\/resumes\/(.+)$/);
    return m ? decodeURIComponent(m[1]) : null;
  } catch {
    return null;
  }
}

/** Path to sign or delete: resume_path first, then whatever resume_url reveals. */
export function resumePathOf(r: Raw): string | null {
  const direct = text(r.resume_path);
  if (direct) return direct.replace(/^\/+/, "");
  return resumePathFromUrl(text(r.resume_url));
}