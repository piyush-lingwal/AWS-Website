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
    // Same semantics as bump_notification(): one atomic add, returns the new count.
    bump: async (id, increment) => {
      const row = store.get(id);
      if (!row) return null;
      row.group_count += increment;
      return { group_count: row.group_count };
    },
    // Same guard as server.ts: only while the row still has this count.
    setGroupText: async (id, groupCount, text) => {
      const row = store.get(id);
      if (row && row.group_count === groupCount) Object.assign(row, text);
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

test("concurrent grouped notifies keep every increment and the newest text", async () => {
  const { deps, store } = makeDeps(["a"]);
  const input = { type: "media_uploaded" as const, actorId: "m", params: { uploader: "Ravi", eventName: "Day" }, groupScope: "e1:m" };
  await notify(deps, { ...input, increment: 1 });
  // Hold back the first text write until the other request has written its
  // text, so the older writer comes last.
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const write = deps.setGroupText;
  let calls = 0;
  deps.setGroupText = async (id, count, text) => {
    if (calls++ === 0) {
      await held;
      return write(id, count, text);
    }
    await write(id, count, text);
    release();
  };
  const results = await Promise.all([notify(deps, { ...input, increment: 2 }), notify(deps, { ...input, increment: 3 })]);
  assert.deepEqual(results.map((r) => r.grouped), [1, 1]);
  assert.equal(store.size, 1);
  const row = [...store.values()][0];
  assert.equal(row.group_count, 6);
  assert.match(row.body, /uploaded 6 items/);
});

test("a group row that vanished is skipped without throwing", async () => {
  const { deps, store, delivered } = makeDeps(["a"], { bump: async () => null });
  await notify(deps, { type: "media_uploaded", actorId: "m", params: {}, groupScope: "e1:m" });
  const res = await notify(deps, { type: "media_uploaded", actorId: "m", params: {}, groupScope: "e1:m" });
  assert.equal(res.grouped, 0);
  assert.equal(store.size, 1);
  assert.equal(delivered.length, 1);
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
  assert.deepEqual(res, { recipients: 0, created: 0, grouped: 0, duplicates: 0, failed: 0 });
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
test("a dedupe key announces once per recipient and skips repeats", async () => {
  const { deps, store, delivered } = makeDeps(["a", "b"]);
  const input = { type: "app_update" as const, actorId: null, params: { kind: "apk", version: "1.0.1" }, dedupeKey: "app_update:apk:2" };
  const first = await notify(deps, input);
  assert.deepEqual([first.created, first.duplicates, first.failed], [2, 0, 0]);
  assert.equal(store.size, 2);
  assert.equal([...store.values()][0].group_key, "app_update:apk:2");
  const second = await notify(deps, input);
  assert.deepEqual([second.created, second.duplicates], [0, 2]);
  assert.equal(store.size, 2);
  assert.equal(delivered.length, 1, "no second push");
  assert.ok([...store.values()].every((r) => r.group_count === 1));
});

test("a dedupe key that loses an insert race is skipped, not bumped", async () => {
  const { deps, store, delivered } = makeDeps(["a"], { insert: async () => null });
  const res = await notify(deps, { type: "app_update", actorId: null, params: { kind: "ota" }, dedupeKey: "app_update:ota:x" });
  assert.deepEqual([res.created, res.duplicates, res.grouped], [0, 1, 0]);
  assert.equal(store.size, 0);
  assert.equal(delivered.length, 0);
});

test("an insert that throws is counted as failed", async () => {
  const { deps, delivered } = makeDeps(["a", "b"], {
    insert: async () => {
      throw new Error("23514");
    },
  });
  const res = await notify(deps, { type: "app_update", actorId: null, params: { kind: "ota" }, dedupeKey: "app_update:ota:x" });
  assert.deepEqual([res.recipients, res.created, res.failed], [2, 0, 2]);
  assert.equal(delivered.length, 0);
});
