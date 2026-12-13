// ============================================================
// Notifications — real wiring (server only)
// ============================================================
//
//   notifyEvent(input)     call from a route handler AFTER the action
//                          succeeded. Creates the inbox rows and sends the
//                          push inline (3 s budget). NEVER throws.
//   runPushCron(options)   used by POST /api/cron/notifications.
//
// The logic lives in notify.ts and push.ts (unit-tested with fakes). This
// file only connects them to Supabase (service role) and Expo.
//
// Until the notifications / app_devices migrations are applied every call
// logs a warning and does nothing, so the main operations keep working.
// Until public.bump_notification() is applied, grouped counts use a
// non-atomic read-then-write (with a warning) instead of failing.
//
// ============================================================
import { Expo, type ExpoPushMessage } from "expo-server-sdk";
import { getAdminClient } from "@/lib/supabase/admin";
import { buildNotification, isNotificationType, type NotificationType } from "./catalogue";
import { notify, type NotifyDeps, type NotifyInput, type NotifyResult, type NotificationRow } from "./notify";
import {
  buildPushMessage,
  pushNotifications,
  runNotificationCron,
  type CronReport,
  type Outgoing,
  type PushDeps,
  type PushPort,
  type PushReceipt,
  type PushStore,
  type PushTicket,
  type SentDelivery,
} from "./push";

type Db = NonNullable<ReturnType<typeof getAdminClient>>;

const warn = (message: string, err?: unknown) =>
  console.warn(`[notifications] ${message}`, err instanceof Error ? err.message : err ?? "");

/** Name shown in notification text for the person who acted. Never an e-mail address. */
export function actorLabel(session: { role: string; user: { user_metadata?: Record<string, unknown> | null } }): string {
  const name = session.user.user_metadata?.display_name;
  if (typeof name === "string" && name.trim()) return name.trim().slice(0, 60);
  return session.role === "super_admin" ? "A super admin" : session.role === "admin" ? "An admin" : "A media member";
}

// ---------- inbox ----------

function notifyDeps(db: Db): NotifyDeps {
  return {
    now: () => Date.now(),
    async listRecipients(audience) {
      let q = db.from("admin_users").select("id");
      if (audience === "super_admins") q = q.eq("role", "super_admin");
      const { data, error } = await q;
      if (error) throw error;
      const ids = (data ?? []).map((r) => r.id as string);
      if (audience === "everyone") {
        const media = await db.from("media_members").select("id").eq("active", true);
        if (media.error) throw media.error;
        ids.push(...(media.data ?? []).map((r) => r.id as string));
      }
      return ids;
    },
    async findByGroupKey(recipientId, groupKey) {
      const { data, error } = await db
        .from("notifications")
        .select("id, group_count")
        .eq("recipient_id", recipientId)
        .eq("group_key", groupKey)
        .maybeSingle();
      if (error) throw error;
      return data ? { id: data.id as string, group_count: data.group_count as number } : null;
    },
    async insert(row) {
      const { data, error } = await db.from("notifications").insert(row).select("id").single();
      if (error) {
        if (error.code === "23505") return null; // lost the (recipient_id, group_key) race
        throw error;
      }
      return { id: data.id as string };
    },
    async bump(id, increment) {
      // Atomic: public.bump_notification() adds to group_count in one UPDATE.
      const { data, error } = await db.rpc("bump_notification", { p_id: id, p_increment: increment });
      if (!error) return typeof data === "number" ? { group_count: data } : null;
      // PGRST202 / 42883: the function is not applied yet. Fall back to the old
      // read-then-write (concurrent requests can undercount until it is applied).
      if (error.code !== "PGRST202" && error.code !== "42883") throw error;
      warn("bump_notification() is missing; apply its migration. Using a non-atomic count update.");
      const { data: row, error: readErr } = await db.from("notifications").select("group_count").eq("id", id).maybeSingle();
      if (readErr) throw readErr;
      if (!row) return null;
      const count = (row.group_count as number) + increment;
      const { error: writeErr } = await db
        .from("notifications")
        .update({ group_count: count, read_at: null, updated_at: new Date().toISOString() })
        .eq("id", id);
      if (writeErr) throw writeErr;
      return { group_count: count };
    },
    async setGroupText(id, groupCount, text) {
      // The group_count guard keeps an older writer from replacing newer text.
      const { error } = await db
        .from("notifications")
        .update({ title: text.title, body: text.body })
        .eq("id", id)
        .eq("group_count", groupCount);
      if (error) throw error;
    },
    warn,
  };
}

// ---------- push ----------

function expoPort(): PushPort {
  const expo = new Expo({ accessToken: process.env.EXPO_ACCESS_TOKEN?.trim() || undefined });
  const toResult = (t: { status: "ok"; id?: string } | { status: "error"; message?: string; details?: { error?: string } }): PushTicket =>
    t.status === "ok" ? { status: "ok", id: t.id ?? "" } : { status: "error", message: t.message, error: t.details?.error };
  return {
    async send(messages) {
      const tickets = await expo.sendPushNotificationsAsync(messages as ExpoPushMessage[]);
      return tickets.map((t) => toResult(t as Parameters<typeof toResult>[0]));
    },
    async receipts(ids) {
      const receipts = await expo.getPushNotificationReceiptsAsync(ids);
      const out: Record<string, PushReceipt> = {};
      for (const [id, r] of Object.entries(receipts)) out[id] = toResult(r as Parameters<typeof toResult>[0]);
      return out;
    },
  };
}

function pushStore(db: Db): PushStore {
  return {
    async devicesFor(userIds) {
      if (userIds.length === 0) return [];
      const { data, error } = await db
        .from("app_devices")
        .select("id, user_id, expo_push_token")
        .in("user_id", userIds)
        .eq("push_enabled", true)
        .not("expo_push_token", "is", null)
        .is("signed_out_at", null)
        .is("revoked_at", null);
      if (error) throw error;
      return (data ?? []) as { id: string; user_id: string; expo_push_token: string }[];
    },
    async mutedUsers(userIds, type) {
      const { data, error } = await db
        .from("notification_preferences")
        .select("user_id")
        .eq("type", type)
        .eq("push_enabled", false)
        .in("user_id", userIds);
      if (error) throw error;
      return new Set((data ?? []).map((r) => r.user_id as string));
    },
    async upsertPending(pairs) {
      const now = new Date().toISOString();
      const { data, error } = await db
        .from("push_deliveries")
        .upsert(
          pairs.map((p) => ({ notification_id: p.notificationId, device_id: p.deviceId, status: "pending", ticket_id: null, error: null, attempts: 0, updated_at: now })),
          { onConflict: "notification_id,device_id" }
        )
        .select("id, notification_id, device_id");
      if (error) throw error;
      return (data ?? []).map((r) => ({ id: r.id as string, notificationId: r.notification_id as string, deviceId: r.device_id as string }));
    },
    async markSent(id, ticketId, attempts) {
      const { error } = await db.from("push_deliveries").update({ status: "sent", ticket_id: ticketId, error: null, attempts, updated_at: new Date().toISOString() }).eq("id", id);
      if (error) throw error;
    },
    async markFailed(id, message, attempts) {
      const { error } = await db.from("push_deliveries").update({ status: "failed", error: message.slice(0, 400), attempts, updated_at: new Date().toISOString() }).eq("id", id);
      if (error) throw error;
    },
    async markDelivered(id) {
      const { error } = await db.from("push_deliveries").update({ status: "delivered", updated_at: new Date().toISOString() }).eq("id", id);
      if (error) throw error;
    },
    async clearToken(deviceId) {
      const { error } = await db.from("app_devices").update({ expo_push_token: null }).eq("id", deviceId);
      if (error) throw error;
    },
    async retryable(limit, maxAttempts) {
      const staleBefore = new Date(Date.now() - 2 * 60_000).toISOString();
      const { data, error } = await db
        .from("push_deliveries")
        .select(
          "id, device_id, attempts, notification:notifications(id, recipient_id, type, title, body, link), device:app_devices(expo_push_token, push_enabled, signed_out_at, revoked_at)"
        )
        .or(`status.eq.pending,and(status.eq.failed,attempts.lt.${maxAttempts})`)
        .lt("attempts", maxAttempts)
        .lt("updated_at", staleBefore)
        .order("updated_at", { ascending: true })
        .limit(limit);
      if (error) throw error;
      const out: Outgoing[] = [];
      for (const r of (data ?? []) as unknown as {
        id: string;
        device_id: string;
        attempts: number;
        notification: { id: string; recipient_id: string; type: string; title: string; body: string; link: string | null } | null;
        device: { expo_push_token: string | null; push_enabled: boolean; signed_out_at: string | null; revoked_at: string | null } | null;
      }[]) {
        const n = r.notification;
        const d = r.device;
        if (!n || !d || !d.expo_push_token || !d.push_enabled || d.signed_out_at || d.revoked_at || !isNotificationType(n.type)) continue;
        const channel = buildNotification(n.type as NotificationType, {}, 1).channel;
        out.push({
          deliveryId: r.id,
          deviceId: r.device_id,
          attempts: r.attempts,
          message: buildPushMessage({ id: n.id, type: n.type as NotificationType, title: n.title, body: n.body, link: n.link ?? "/", channel }, d.expo_push_token),
        });
      }
      return out;
    },
    async awaitingReceipt(olderThanIso, limit) {
      const { data, error } = await db
        .from("push_deliveries")
        .select("id, device_id, ticket_id, updated_at")
        .eq("status", "sent")
        .not("ticket_id", "is", null)
        .lt("updated_at", olderThanIso)
        .order("updated_at", { ascending: true })
        .limit(limit);
      if (error) throw error;
      return (data ?? []).map(
        (r): SentDelivery => ({ deliveryId: r.id as string, deviceId: r.device_id as string, ticketId: r.ticket_id as string, updatedAt: r.updated_at as string })
      );
    },
    async deleteNotificationsBefore(iso) {
      const { count, error } = await db.from("notifications").delete({ count: "exact" }).lt("updated_at", iso);
      if (error) throw error;
      return count ?? 0;
    },
    async deleteDeliveriesBefore(iso) {
      const { count, error } = await db.from("push_deliveries").delete({ count: "exact" }).lt("created_at", iso);
      if (error) throw error;
      return count ?? 0;
    },
  };
}

function pushDeps(db: Db): PushDeps {
  return { port: expoPort(), store: pushStore(db), now: () => Date.now(), warn };
}

// ---------- public API ----------

/** Create inbox rows (and push) for one event. Never throws. Returns the counts. */
export async function notifyEvent(input: NotifyInput): Promise<NotifyResult> {
  const empty: NotifyResult = { recipients: 0, created: 0, grouped: 0, duplicates: 0, failed: 0 };
  try {
    const db = getAdminClient();
    if (!db) return empty;
    const push = pushDeps(db);
    return await notify(
      { ...notifyDeps(db), deliver: async (rows: NotificationRow[]) => void (await pushNotifications(push, rows)) },
      input
    );
  } catch (err) {
    warn("notifyEvent failed", err);
    return empty;
  }
}

/** Hourly job: retries, receipts, cleanup. Throws only when the database is not configured. */
export async function runPushCron(options: { dryRun?: boolean; limit?: number } = {}): Promise<CronReport> {
  const db = getAdminClient();
  if (!db) throw new Error("Database client unavailable.");
  return runNotificationCron(pushDeps(db), options);
}