// ============================================================
// recordAudit — write one row to public.audit_logs. NEVER throws.
// ============================================================
//
// Call it AFTER the mutation succeeded (or with result: "FAILURE" for a
// refused/failed attempt that matters). A failure to write the audit row is
// logged and swallowed: the main operation must still succeed.
//
// Metadata goes through sanitizeMetadata() (no passwords/tokens, <= 4 KB).
// Never pass temporary passwords; they are dropped anyway if the key looks
// like one, but do not rely on that.
//
// Usage:
//   await recordAudit(auth.session, {
//     action: "event.create",
//     resourceId: event.id,
//     metadata: { name: event.name },
//   });
//
// ============================================================
import { getAdminClient } from "@/lib/supabase/admin";
import { AUDIT_ACTIONS, sanitizeMetadata, type AuditAction } from "./actions";
import type { RequestAuth } from "@/lib/auth/request-user";

/** The part of AdminSession / PortalSession that recordAudit needs. */
export interface AuditActor {
  user: { id: string; email?: string | null };
  role: string;
  auth?: Pick<RequestAuth, "client"> & Partial<Pick<RequestAuth, "installationId">> | null;
}

export interface AuditEntry {
  action: AuditAction;
  resourceId?: string | null;
  result?: "SUCCESS" | "FAILURE";
  metadata?: Record<string, unknown>;
}

/** The registered device of this app installation, or null (web, unregistered, or the table is missing). */
async function deviceIdFor(
  db: NonNullable<ReturnType<typeof getAdminClient>>,
  actor: AuditActor
): Promise<string | null> {
  const installationId = actor.auth?.client === "android" ? actor.auth.installationId : null;
  if (!installationId) return null;
  try {
    const { data, error } = await db
      .from("app_devices")
      .select("id")
      .eq("user_id", actor.user.id)
      .eq("installation_id", installationId)
      .maybeSingle();
    return error ? null : ((data?.id as string | undefined) ?? null);
  } catch {
    return null;
  }
}

export async function recordAudit(actor: AuditActor, entry: AuditEntry): Promise<void> {
  try {
    const db = getAdminClient();
    if (!db) {
      console.warn("[audit] Supabase admin client is not configured; skipped", entry.action);
      return;
    }
    const metadata = sanitizeMetadata(entry.metadata);
    const base = {
      user_id: actor.user.id,
      action: entry.action,
      resource_type: AUDIT_ACTIONS[entry.action].resourceType,
      resource_id: entry.resourceId ? String(entry.resourceId).slice(0, 200) : null,
      result: entry.result ?? "SUCCESS",
    };
    const row = {
      ...base,
      metadata,
      actor_email: actor.user.email ?? null,
      actor_role: actor.role,
      client: actor.auth?.client === "android" ? "android" : "web",
      device_id: await deviceIdFor(db, actor),
    };

    const { error } = await db.from("audit_logs").insert(row);
    if (!error) return;

    // The actor columns exist only after migration 20261121000002. Until it
    // is applied, keep the audit trail by folding them into metadata.
    if (error.code === "42703" || error.code === "PGRST204" || /column .* does not exist|schema cache/i.test(error.message)) {
      const fallback = await db.from("audit_logs").insert({
        ...base,
        metadata: sanitizeMetadata({ ...metadata, actorEmail: row.actor_email, actorRole: row.actor_role, client: row.client }),
      });
      if (!fallback.error) return;
      console.warn("[audit] insert failed:", entry.action, fallback.error.message);
      return;
    }
    console.warn("[audit] insert failed:", entry.action, error.message);
  } catch (err) {
    console.warn("[audit] unexpected error:", entry.action, err instanceof Error ? err.message : err);
  }
}
