// ============================================================
// Push delivery through Expo — logic with injected dependencies
// ============================================================
//
// The real Expo client (expo-server-sdk) and the database are plugged in by
// lib/notifications/server.ts, so this file can be tested with node --test.
//
// Rules (docs: PLAN.md "Notifications"):
//   - messages go out in batches of at most 100; payload under 4 KB
//   - no e-mails or phone numbers in a payload (the catalogue never uses them)
//   - a user who muted a type gets NO push for it (the inbox row still exists)
//   - inline send is given 3 s; whatever is not sent stays `pending` and the
//     hourly cron retries it (up to 3 attempts)
//   - receipts are checked >= 15 minutes after sending
//   - DeviceNotRegistered clears the device's token
//   - nothing here throws to the caller of the main operation
//
// ============================================================
import type { NotificationType, PushChannel } from "./catalogue.ts";
import type { NotificationRow } from "./notify.ts";

export const PUSH_BATCH_SIZE = 100;
export const MAX_PAYLOAD_BYTES = 4096;
export const INLINE_SEND_TIMEOUT_MS = 3000;
export const MAX_ATTEMPTS = 3;
export const RECEIPT_DELAY_MS = 15 * 60 * 1000;
export const RECEIPT_GIVE_UP_MS = 24 * 60 * 60 * 1000;
export const NOTIFICATION_RETENTION_DAYS = 90;
export const DELIVERY_RETENTION_DAYS = 7;

export interface PushMessage {
  to: string;
  title: string;
  body: string;
  data: { notificationId: string; type: string; link: string };
  channelId: PushChannel;
  sound: "default";
  priority: "high";
}

export type PushTicket = { status: "ok"; id: string } | { status: "error"; message?: string; error?: string };
export type PushReceipt = PushTicket;

/** The Expo service. `send` gets at most PUSH_BATCH_SIZE messages and returns one ticket per message, in order. */
export interface PushPort {
  send: (messages: PushMessage[]) => Promise<PushTicket[]>;
  receipts: (ticketIds: string[]) => Promise<Record<string, PushReceipt>>;
}

export interface Outgoing {
  deliveryId: string;
  deviceId: string;
  attempts: number;
  message: PushMessage;
}

export interface SentDelivery {
  deliveryId: string;
  deviceId: string;
  ticketId: string;
  updatedAt: string;
}

export interface PushStore {
  /** Devices that may receive a push: push_enabled, token set, not signed out or revoked. */
  devicesFor: (userIds: string[]) => Promise<{ id: string; user_id: string; expo_push_token: string }[]>;
  /** Users (of those given) who muted this type. */
  mutedUsers: (userIds: string[], type: NotificationType) => Promise<Set<string>>;
  /** Creates or resets (status pending, attempts 0) one delivery per (notification, device). */
  upsertPending: (pairs: { notificationId: string; deviceId: string }[]) => Promise<{ id: string; notificationId: string; deviceId: string }[]>;
  markSent: (deliveryId: string, ticketId: string, attempts: number) => Promise<void>;
  markFailed: (deliveryId: string, error: string, attempts: number) => Promise<void>;
  markDelivered: (deliveryId: string) => Promise<void>;
  clearToken: (deviceId: string) => Promise<void>;
  /** Pending deliveries (and failed ones under the attempt limit) with the message to resend. */
  retryable: (limit: number, maxAttempts: number) => Promise<Outgoing[]>;
  /** Deliveries in `sent` status waiting for a receipt. */
  awaitingReceipt: (olderThanIso: string, limit: number) => Promise<SentDelivery[]>;
  deleteNotificationsBefore: (iso: string) => Promise<number>;
  deleteDeliveriesBefore: (iso: string) => Promise<number>;
}

export interface PushDeps {
  port: PushPort;
  store: PushStore;
  now: () => number;
  warn?: (message: string, err?: unknown) => void;
}

// ---------- pure helpers ----------

export function chunk<T>(items: readonly T[], size = PUSH_BATCH_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

const byteLength = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;

export function buildPushMessage(
  n: Pick<NotificationRow, "id" | "type" | "title" | "body" | "link" | "channel">,
  token: string
): PushMessage {
  const message: PushMessage = {
    to: token,
    title: n.title,
    body: n.body,
    data: { notificationId: n.id, type: n.type, link: n.link },
    channelId: n.channel,
    sound: "default",
    priority: "high",
  };
  // Titles and bodies are already capped (120 / 500); this is the last guard for the 4 KB limit.
  if (byteLength(message) >= MAX_PAYLOAD_BYTES) message.body = message.body.slice(0, 200);
  return message;
}

export function isDeviceNotRegistered(t: PushTicket): boolean {
  return t.status === "error" && t.error === "DeviceNotRegistered";
}

function failureText(t: PushTicket): string {
  if (t.status !== "error") return "";
  return (t.error ? `${t.error}: ` : "") + (t.message ?? "push failed").slice(0, 300);
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// ---------- sending ----------

/** Sends one batch and records the outcome of each message. Failures leave the delivery `pending` (retry) or `failed`. */
async function sendBatch(deps: PushDeps, batch: Outgoing[], timeoutMs: number): Promise<void> {
  const result = await withTimeout(
    deps.port.send(batch.map((b) => b.message)).catch((err) => {
      deps.warn?.("push: Expo request failed", err);
      return null;
    }),
    timeoutMs
  );
  if (result === "timeout" || result === null) return; // still pending; the cron retries
  for (let i = 0; i < batch.length; i++) {
    const item = batch[i];
    const ticket = result[i];
    const attempts = item.attempts + 1;
    try {
      if (ticket && ticket.status === "ok") {
        await deps.store.markSent(item.deliveryId, ticket.id, attempts);
      } else {
        await deps.store.markFailed(item.deliveryId, ticket ? failureText(ticket) : "no ticket returned", attempts);
        if (ticket && isDeviceNotRegistered(ticket)) await deps.store.clearToken(item.deviceId);
      }
    } catch (err) {
      deps.warn?.("push: could not record a delivery result", err);
    }
  }
}

/** Push for freshly created or updated inbox rows. Never throws. */
export async function pushNotifications(
  deps: PushDeps,
  rows: NotificationRow[],
  timeoutMs = INLINE_SEND_TIMEOUT_MS
): Promise<{ queued: number }> {
  try {
    if (rows.length === 0) return { queued: 0 };
    const userIds = [...new Set(rows.map((r) => r.recipient_id))];
    const devices = await deps.store.devicesFor(userIds);
    if (devices.length === 0) return { queued: 0 };

    const mutedByType = new Map<NotificationType, Set<string>>();
    for (const type of new Set(rows.map((r) => r.type))) {
      mutedByType.set(type, await deps.store.mutedUsers(userIds, type));
    }

    const wanted: { row: NotificationRow; device: (typeof devices)[number] }[] = [];
    for (const row of rows) {
      if (mutedByType.get(row.type)?.has(row.recipient_id)) continue;
      for (const device of devices) {
        if (device.user_id === row.recipient_id) wanted.push({ row, device });
      }
    }
    if (wanted.length === 0) return { queued: 0 };

    const created = await deps.store.upsertPending(wanted.map((w) => ({ notificationId: w.row.id, deviceId: w.device.id })));
    const idByPair = new Map(created.map((c) => [`${c.notificationId}|${c.deviceId}`, c.id]));
    const outgoing: Outgoing[] = [];
    for (const w of wanted) {
      const deliveryId = idByPair.get(`${w.row.id}|${w.device.id}`);
      if (!deliveryId) continue;
      outgoing.push({ deliveryId, deviceId: w.device.id, attempts: 0, message: buildPushMessage(w.row, w.device.expo_push_token) });
    }
    // One overall time budget for the inline attempt; the rest is picked up by the cron.
    const deadline = deps.now() + timeoutMs;
    for (const batch of chunk(outgoing)) {
      const left = deadline - deps.now();
      if (left <= 0) break;
      await sendBatch(deps, batch, left);
    }
    return { queued: outgoing.length };
  } catch (err) {
    deps.warn?.("push: failed", err);
    return { queued: 0 };
  }
}

// ---------- cron work ----------

export interface CronReport {
  retried: number;
  receiptsChecked: number;
  delivered: number;
  failed: number;
  deletedNotifications: number;
  deletedDeliveries: number;
}

/** Retries pending sends, reads receipts and deletes old rows. Never throws; errors are counted in the report. */
export async function runNotificationCron(deps: PushDeps, opts: { dryRun?: boolean; limit?: number } = {}): Promise<CronReport> {
  const limit = Math.min(Math.max(opts.limit ?? 200, 1), 1000);
  const report: CronReport = { retried: 0, receiptsChecked: 0, delivered: 0, failed: 0, deletedNotifications: 0, deletedDeliveries: 0 };
  const now = deps.now();

  // 1. retry
  try {
    const items = await deps.store.retryable(limit, MAX_ATTEMPTS);
    report.retried = items.length;
    if (!opts.dryRun) for (const batch of chunk(items)) await sendBatch(deps, batch, 20_000);
  } catch (err) {
    deps.warn?.("push cron: retry step failed", err);
  }

  // 2. receipts
  try {
    const waiting = await deps.store.awaitingReceipt(new Date(now - RECEIPT_DELAY_MS).toISOString(), limit);
    report.receiptsChecked = waiting.length;
    if (!opts.dryRun && waiting.length > 0) {
      const receipts: Record<string, PushReceipt> = {};
      for (const batch of chunk(waiting)) {
        Object.assign(receipts, await deps.port.receipts(batch.map((w) => w.ticketId)));
      }
      for (const w of waiting) {
        const receipt = receipts[w.ticketId];
        if (receipt?.status === "ok") {
          await deps.store.markDelivered(w.deliveryId);
          report.delivered++;
        } else if (receipt) {
          await deps.store.markFailed(w.deliveryId, failureText(receipt), MAX_ATTEMPTS);
          if (isDeviceNotRegistered(receipt)) await deps.store.clearToken(w.deviceId);
          report.failed++;
        } else if (now - Date.parse(w.updatedAt) > RECEIPT_GIVE_UP_MS) {
          await deps.store.markFailed(w.deliveryId, "no receipt after 24 hours", MAX_ATTEMPTS);
          report.failed++;
        }
      }
    }
  } catch (err) {
    deps.warn?.("push cron: receipt step failed", err);
  }

  // 3. cleanup
  try {
    if (!opts.dryRun) {
      report.deletedNotifications = await deps.store.deleteNotificationsBefore(new Date(now - NOTIFICATION_RETENTION_DAYS * 86_400_000).toISOString());
      report.deletedDeliveries = await deps.store.deleteDeliveriesBefore(new Date(now - DELIVERY_RETENTION_DAYS * 86_400_000).toISOString());
    }
  } catch (err) {
    deps.warn?.("push cron: cleanup step failed", err);
  }
  return report;
}