// Run with:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_PAYLOAD_BYTES,
  PUSH_BATCH_SIZE,
  buildPushMessage,
  chunk,
  pushNotifications,
  runNotificationCron,
  type Outgoing,
  type PushDeps,
  type PushMessage,
  type PushStore,
  type PushTicket,
  type SentDelivery,
} from "../../lib/notifications/push.ts";
import type { NotificationRow } from "../../lib/notifications/notify.ts";

const row = (id: string, recipient: string, type: NotificationRow["type"] = "application_new"): NotificationRow => ({
  id,
  recipient_id: recipient,
  type,
  title: "T",
  body: "B",
  link: "/admin/registrations",
  channel: "activity",
  group_count: 1,
});

interface Log {
  sent: PushMessage[][];
  sentOk: Record<string, { ticket: string; attempts: number }>;
  failed: Record<string, { error: string; attempts: number }>;
  delivered: string[];
  cleared: string[];
}

function fakes(opts: {
  devices?: { id: string; user_id: string; expo_push_token: string }[];
  muted?: Record<string, string[]>;
  tickets?: (batch: PushMessage[]) => PushTicket[] | Promise<PushTicket[]>;
  retryable?: Outgoing[];
  awaiting?: SentDelivery[];
  receipts?: Record<string, PushTicket>;
  now?: number;
}) {
  const log: Log = { sent: [], sentOk: {}, failed: {}, delivered: [], cleared: [] };
  let seq = 0;
  const store: PushStore = {
    devicesFor: async (ids) => (opts.devices ?? []).filter((d) => ids.includes(d.user_id)),
    mutedUsers: async (_ids, type) => new Set(opts.muted?.[type] ?? []),
    upsertPending: async (pairs) => pairs.map((p) => ({ id: `d${++seq}`, ...p })),
    markSent: async (id, ticket, attempts) => void (log.sentOk[id] = { ticket, attempts }),
    markFailed: async (id, error, attempts) => void (log.failed[id] = { error, attempts }),
    markDelivered: async (id) => void log.delivered.push(id),
    clearToken: async (id) => void log.cleared.push(id),
    retryable: async () => opts.retryable ?? [],
    awaitingReceipt: async () => opts.awaiting ?? [],
    deleteNotificationsBefore: async () => 4,
    deleteDeliveriesBefore: async () => 2,
  };
  const deps: PushDeps = {
    port: {
      send: async (batch) => {
        log.sent.push(batch);
        return opts.tickets ? opts.tickets(batch) : batch.map((_, i) => ({ status: "ok", id: `t${log.sent.length}-${i}` }) as PushTicket);
      },
      receipts: async () => opts.receipts ?? {},
    },
    store,
    now: () => opts.now ?? 1_700_000_000_000,
  };
  return { deps, log };
}

test("chunk splits into batches of 100", () => {
  assert.equal(PUSH_BATCH_SIZE, 100);
  const parts = chunk(Array.from({ length: 250 }, (_, i) => i));
  assert.deepEqual(parts.map((p) => p.length), [100, 100, 50]);
  assert.deepEqual(chunk([]), []);
});

test("buildPushMessage keeps the payload under 4 KB and carries the channel and link", () => {
  const m = buildPushMessage({ ...row("n1", "u1"), body: "x".repeat(9000) }, "ExponentPushToken[abcdefghij]");
  assert.ok(new TextEncoder().encode(JSON.stringify(m)).length < MAX_PAYLOAD_BYTES);
  assert.equal(m.channelId, "activity");
  assert.equal(m.data.link, "/admin/registrations");
  assert.equal(m.data.notificationId, "n1");
});

test("pushes to every device of each recipient, skipping muted users", async () => {
  const { deps, log } = fakes({
    devices: [
      { id: "dev1", user_id: "u1", expo_push_token: "ExponentPushToken[aaaaaaaaaa]" },
      { id: "dev2", user_id: "u1", expo_push_token: "ExponentPushToken[bbbbbbbbbb]" },
      { id: "dev3", user_id: "u2", expo_push_token: "ExponentPushToken[cccccccccc]" },
    ],
    muted: { application_new: ["u2"] },
  });
  const res = await pushNotifications(deps, [row("n1", "u1"), row("n2", "u2")]);
  assert.equal(res.queued, 2);
  assert.equal(log.sent.flat().length, 2);
  assert.deepEqual(log.sent.flat().map((m) => m.to).sort(), ["ExponentPushToken[aaaaaaaaaa]", "ExponentPushToken[bbbbbbbbbb]"]);
  assert.equal(Object.keys(log.sentOk).length, 2);
  assert.equal(Object.values(log.sentOk)[0].attempts, 1);
});

test("a muted type does not stop other types", async () => {
  const { deps, log } = fakes({
    devices: [{ id: "dev1", user_id: "u1", expo_push_token: "ExponentPushToken[aaaaaaaaaa]" }],
    muted: { application_new: ["u1"] },
  });
  await pushNotifications(deps, [row("n1", "u1", "application_new"), row("n2", "u1", "media_uploaded")]);
  assert.equal(log.sent.flat().length, 1);
  assert.equal(log.sent.flat()[0].data.type, "media_uploaded");
});

test("more than 100 messages are sent in several batches", async () => {
  const devices = Array.from({ length: 130 }, (_, i) => ({ id: `dev${i}`, user_id: `u${i}`, expo_push_token: `ExponentPushToken[token${String(i).padStart(6, "0")}]` }));
  const rows = devices.map((d, i) => row(`n${i}`, d.user_id));
  const { deps, log } = fakes({ devices });
  await pushNotifications(deps, rows);
  assert.deepEqual(log.sent.map((b) => b.length), [100, 30]);
});

test("DeviceNotRegistered fails the delivery and clears the token", async () => {
  const { deps, log } = fakes({
    devices: [{ id: "dev1", user_id: "u1", expo_push_token: "ExponentPushToken[aaaaaaaaaa]" }],
    tickets: () => [{ status: "error", error: "DeviceNotRegistered", message: "gone" }],
  });
  await pushNotifications(deps, [row("n1", "u1")]);
  assert.deepEqual(log.cleared, ["dev1"]);
  assert.match(Object.values(log.failed)[0].error, /DeviceNotRegistered/);
});

test("an Expo outage or timeout leaves deliveries pending and never throws", async () => {
  const down = fakes({
    devices: [{ id: "dev1", user_id: "u1", expo_push_token: "ExponentPushToken[aaaaaaaaaa]" }],
    tickets: () => { throw new Error("expo down"); },
  });
  await assert.doesNotReject(pushNotifications(down.deps, [row("n1", "u1")]));
  assert.equal(Object.keys(down.log.sentOk).length + Object.keys(down.log.failed).length, 0);

  const slow = fakes({
    devices: [{ id: "dev1", user_id: "u1", expo_push_token: "ExponentPushToken[aaaaaaaaaa]" }],
    tickets: () => new Promise<PushTicket[]>((r) => setTimeout(() => r([{ status: "ok", id: "late" }]), 200)),
  });
  slow.deps.now = () => Date.now();
  await pushNotifications(slow.deps, [row("n1", "u1")], 20);
  assert.equal(Object.keys(slow.log.sentOk).length, 0);
});

test("cron retries pending deliveries, reads receipts and cleans up", async () => {
  const now = 1_700_000_000_000;
  const msg = buildPushMessage(row("n9", "u1"), "ExponentPushToken[aaaaaaaaaa]");
  const { deps, log } = fakes({
    now,
    retryable: [{ deliveryId: "r1", deviceId: "dev1", attempts: 1, message: msg }],
    awaiting: [
      { deliveryId: "s1", deviceId: "dev1", ticketId: "tk1", updatedAt: new Date(now - 3_600_000).toISOString() },
      { deliveryId: "s2", deviceId: "dev2", ticketId: "tk2", updatedAt: new Date(now - 3_600_000).toISOString() },
      { deliveryId: "s3", deviceId: "dev3", ticketId: "tk3", updatedAt: new Date(now - 3_600_000).toISOString() },
      { deliveryId: "s4", deviceId: "dev4", ticketId: "tk4", updatedAt: new Date(now - 90_000_000).toISOString() },
    ],
    receipts: { tk1: { status: "ok", id: "tk1" }, tk2: { status: "error", error: "DeviceNotRegistered", message: "x" } },
  });
  const report = await runNotificationCron(deps);
  assert.equal(report.retried, 1);
  assert.equal(log.sentOk["r1"].attempts, 2);
  assert.deepEqual(log.delivered, ["s1"]);
  assert.ok(log.failed["s2"]);
  assert.deepEqual(log.cleared, ["dev2"]);
  assert.equal(log.failed["s3"], undefined, "no receipt yet and under 24 h: keep waiting");
  assert.match(log.failed["s4"].error, /no receipt/);
  assert.equal(report.delivered, 1);
  assert.equal(report.failed, 2);
  assert.equal(report.deletedNotifications, 4);
  assert.equal(report.deletedDeliveries, 2);
});

test("cron dry run changes nothing", async () => {
  const msg = buildPushMessage(row("n9", "u1"), "ExponentPushToken[aaaaaaaaaa]");
  const { deps, log } = fakes({ retryable: [{ deliveryId: "r1", deviceId: "dev1", attempts: 0, message: msg }] });
  const report = await runNotificationCron(deps, { dryRun: true });
  assert.equal(report.retried, 1);
  assert.equal(log.sent.length, 0);
  assert.equal(report.deletedNotifications, 0);
});