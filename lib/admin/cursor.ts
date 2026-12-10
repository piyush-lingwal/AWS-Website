// ============================================================
// Keyset pagination cursors — PURE logic
// ============================================================
//
// A cursor is the (timestamp, id) of the last row of a page, packed as
// base64url JSON. Lists are ordered by timestamp DESC then id DESC, so the
// next page is "older than the cursor". Malformed cursors decode to null and
// the route answers 400.
//
// Tested by tests/admin/cursor.test.ts. Used by /api/app/notifications and
// /api/admin/audit-logs.
//
// ============================================================
export interface Cursor {
  /** ISO timestamp of the last row. */
  t: string;
  /** Id of the last row (tie-breaker). */
  id: string;
}

export const DEFAULT_PAGE_SIZE = 30;
export const MAX_PAGE_SIZE = 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC_ID = /^[0-9]{1,19}$/;

function toBase64Url(text: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(text))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): string {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  const bin = atob(padded);
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

export function encodeCursor(cursor: Cursor): string {
  return toBase64Url(JSON.stringify({ t: cursor.t, id: cursor.id }));
}

export function decodeCursor(value: string | null | undefined): Cursor | null {
  if (!value || value.length > 300 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const parsed = JSON.parse(fromBase64Url(value)) as { t?: unknown; id?: unknown };
    if (typeof parsed.t !== "string" || typeof parsed.id !== "string") return null;
    // Keep the database's own text (microseconds included): rounding it to milliseconds could skip rows.
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(parsed.t) || Number.isNaN(Date.parse(parsed.t))) return null;
    if (!UUID.test(parsed.id) && !NUMERIC_ID.test(parsed.id)) return null;
    return { t: parsed.t, id: parsed.id };
  } catch {
    return null;
  }
}

/** `limit` query parameter: whole number 1..MAX_PAGE_SIZE, default DEFAULT_PAGE_SIZE. */
export function parseLimit(value: string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return DEFAULT_PAGE_SIZE;
  if (!/^[0-9]{1,4}$/.test(value)) return null;
  const n = Number(value);
  return n >= 1 && n <= MAX_PAGE_SIZE ? n : null;
}

/**
 * PostgREST `or` filter for "strictly older than the cursor" when ordered by
 * (timeColumn DESC, idColumn DESC). The cursor values are validated by
 * decodeCursor, so they are safe to put in the filter string.
 */
export function olderThanFilter(cursor: Cursor, timeColumn: string, idColumn = "id"): string {
  return `${timeColumn}.lt.${cursor.t},and(${timeColumn}.eq.${cursor.t},${idColumn}.lt.${cursor.id})`;
}

/** Splits `limit + 1` fetched rows into the page and the next cursor. */
export function pageOf<T>(rows: T[], limit: number, cursorOf: (row: T) => Cursor): { items: T[]; nextCursor: string | null } {
  if (rows.length <= limit) return { items: rows, nextCursor: null };
  const items = rows.slice(0, limit);
  return { items, nextCursor: encodeCursor(cursorOf(items[items.length - 1])) };
}