// Run with:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import { notify, type NewNotification, type NotifyDeps, type NotificationRow } from "../../lib/notifications/notify.ts";

function makeDeps(recipients: string[], overrides: Partial<NotifyDeps> = {}) {
  const store = new Map<string, NewNotification & { id: string }>();
  const delivered: NotificationRow[][] = [];
  const warnings: string[] = [];
  let seq = 0;
  const deps: NotifyDeps = {
    now: () => 1_700_000_000_000,
    listRecipients: async () => recipients,
    findByGroupKey: async (r, k) => {
      const row = [...store.values()].find((v) => v.recipient_id === r && v.group_key === k);
      return row ? { id: row.id, group_count: row.group_count } : null;
    },
    insert: async (row) => {
      const id = `n${++seq}`;
      store.set(id, { ...row, id });
      return { id };
    },
    bump: async (id, patch) => {
      const row = store.get(id);
      if (!row) return false;
      Object.assign(row, patch);
      return true;
    },
    deliver: async (rows) => {
      delivered.push(rows);
    },
    warn: (m) => warnings.push(m),
    ...overrides,
  };
  return { deps, store, delivered, warnings };
}

test("the actor is never notified, even inside the audience", async () => {
  const { deps, store } = makeDeps(["a", "b", "c"]);
  const res = await notify(deps, { type: "event_deleted", actorId: "b", params: { actor: "B", eventName: "X" } });
  assert.equal(res.recipients, 2);
  assert.equal(res.created, 2);
  assert.deepEqual([...store.values()].map((r) => r.recipient_id).sort(), ["a", "c"]);
});

test("a grouped type folds repeats into one row and counts them", async () => {
  const { deps, store, delivered } = makeDeps(["a"]);
  await notify(deps, { type: "media_uploaded", actorId: "m", params: { uploader: "Ravi", eventName: "Day" }, groupScope: "e1:m", increment: 3 });
  const res = await notify(deps, { type: "media_uploaded", actorId: "m", params: { uploader: "Ravi", eventName: "Day" }, groupScope: "e1:m", increment: 2 });
  assert.equal(store.size, 1);
  assert.equal(res.grouped, 1);
  const row = [...store.values()][0];
  assert.equal(row.group_count, 5);
  assert.match(row.body, /uploaded 5 items/);
  assert.equal(delivered.length, 2);
});

test("different scopes do not group", async () => {
  const { deps, store } = makeDeps(["a"]);
  await notify(deps, { type: "media_uploaded", actorId: "m", params: {}, groupScope: "e1:m" });
  await notify(deps, { type: "media_uploaded", actorId: "m", params: {}, groupScope: "e2:m" });
  assert.equal(store.size, 2);
});

test("a lost insert race folds into the winning row", async () => {
  let first = true;
  const { deps, store } = makeDeps(["a"], {
    insert: async () => {
      if (first) {
        first = false;
        store.set("w", { id: "w", recipient_id: "a", type: "application_new", title: "t", body: "b", link: "/x", actor_id: null, group_key: "application_new:all:" + Math.floor(1_700_000_000_000 / 600000), group_count: 1 });
        return null;
      }
      return { id: "never" };
    },
  });
  const res = await notify(deps, { type: "application_new", actorId: null, params: { name: "Asha" } });
  assert.equal(res.grouped, 1);
  assert.equal(store.get("w")?.group_count, 2);
});

test("no recipients means nothing happens", async () => {
  const { deps, store, delivered } = makeDeps(["actor"]);
  const res = await notify(deps, { type: "bulk_deleted", actorId: "actor", params: {} });
  assert.deepEqual(res, { recipients: 0, created: 0, grouped: 0 });
  assert.equal(store.size, 0);
  assert.equal(delivered.length, 0);
});

test("notify never throws: recipient lookup, per-recipient and push failures are swallowed", async () => {
  const a = makeDeps(["a"], { listRecipients: async () => { throw new Error("db down"); } });
  await assert.doesNotReject(notify(a.deps, { type: "bulk_deleted", actorId: null, params: {} }));
  assert.ok(a.warnings.length > 0);

  const b = makeDeps(["a", "b"], { insert: async (row) => { if (row.recipient_id === "a") throw new Error("boom"); return { id: "ok" }; } });
  const res = await notify(b.deps, { type: "bulk_deleted", actorId: null, params: {} });
  assert.equal(res.created, 1);

  const c = makeDeps(["a"], { deliver: async () => { throw new Error("expo down"); } });
  const res2 = await notify(c.deps, { type: "bulk_deleted", actorId: null, params: {} });
  assert.equal(res2.created, 1);
  assert.ok(c.warnings.some((w) => /push/.test(w)));
});