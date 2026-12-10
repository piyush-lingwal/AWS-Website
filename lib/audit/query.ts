// ============================================================
// Activity log query + row mapping — PURE logic
// ============================================================
//
// Used by GET /api/admin/audit-logs (super admin). Validates the filters and
// turns an audit_logs row into what the app shows: a sentence from
// describe(), who did it, and from which client.
//
// Tested by tests/audit/query.test.ts.
//
// ============================================================
import { AUDIT_ACTIONS, describe, isAuditAction } from "./actions.ts";

export type Validation<T> = { ok: true; value: T } | { ok: false; error: string };

export interface AuditQuery {
  action: string | null;
  userId: string | null;
  resourceType: string | null;
  client: "web" | "android" | "system" | null;
  result: "SUCCESS" | "FAILURE" | null;
  /** ISO timestamps (inclusive from, exclusive to). */
  from: string | null;
  to: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const RESOURCE_TYPES: readonly string[] = [...new Set(Object.values(AUDIT_ACTIONS).map((a) => a.resourceType))];

function isoOrNull(value: string | null): string | null | "bad" {
  if (value === null || value === "") return null;
  if (value.length > 40) return "bad";
  const t = Date.parse(value);
  return Number.isNaN(t) ? "bad" : new Date(t).toISOString();
}

export function parseAuditQuery(params: { get: (name: string) => string | null }): Validation<AuditQuery> {
  const action = params.get("action");
  if (action && !isAuditAction(action)) return { ok: false, error: "Unknown action filter." };

  const userId = params.get("userId");
  if (userId && !UUID.test(userId)) return { ok: false, error: "userId must be a user id." };

  const resourceType = params.get("resourceType");
  if (resourceType && !RESOURCE_TYPES.includes(resourceType)) return { ok: false, error: "Unknown resource type." };

  const client = params.get("client");
  if (client && client !== "web" && client !== "android" && client !== "system") return { ok: false, error: "client must be web, android or system." };

  const result = params.get("result");
  if (result && result !== "SUCCESS" && result !== "FAILURE") return { ok: false, error: "result must be SUCCESS or FAILURE." };

  const from = isoOrNull(params.get("from"));
  const to = isoOrNull(params.get("to"));
  if (from === "bad" || to === "bad") return { ok: false, error: "from and to must be dates." };
  if (from && to && from > to) return { ok: false, error: "from must be before to." };

  return {
    ok: true,
    value: {
      action: action || null,
      userId: userId || null,
      resourceType: resourceType || null,
      client: (client as AuditQuery["client"]) || null,
      result: (result as AuditQuery["result"]) || null,
      from,
      to,
    },
  };
}

export interface AuditEntry {
  id: string;
  at: string;
  action: string;
  label: string;
  sentence: string;
  result: "SUCCESS" | "FAILURE";
  resourceType: string;
  resourceId: string | null;
  actorId: string | null;
  actorEmail: string | null;
  actorRole: string | null;
  client: "web" | "android" | "system";
  deviceId: string | null;
}

type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** Rows written before the actor columns existed carry those details in metadata. */
export function toAuditEntry(row: Row): AuditEntry {
  const metadata = row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata) ? (row.metadata as Row) : {};
  const action = String(row.action ?? "");
  const client = str(row.client) ?? str(metadata.client);
  return {
    id: String(row.id ?? ""),
    at: String(row.created_at ?? ""),
    action,
    label: isAuditAction(action) ? AUDIT_ACTIONS[action].label : action,
    sentence: describe(action, metadata),
    result: row.result === "FAILURE" ? "FAILURE" : "SUCCESS",
    resourceType: String(row.resource_type ?? ""),
    resourceId: str(row.resource_id),
    actorId: str(row.user_id),
    actorEmail: str(row.actor_email) ?? str(metadata.actorEmail),
    actorRole: str(row.actor_role) ?? str(metadata.actorRole),
    client: client === "android" || client === "system" ? client : "web",
    deviceId: str(row.device_id),
  };
}