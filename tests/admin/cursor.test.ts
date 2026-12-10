// Run with:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PAGE_SIZE, decodeCursor, encodeCursor, olderThanFilter, pageOf, parseLimit } from "../../lib/admin/cursor.ts";

const ID = "3f2b1c9e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";

test("encode/decode round trip", () => {
  const c = { t: "2026-03-04T05:06:07.000Z", id: ID };
  assert.deepEqual(decodeCursor(encodeCursor(c)), c);
  assert.deepEqual(decodeCursor(encodeCursor({ t: "2026-03-04T05:06:07.000Z", id: "12345" })), { t: "2026-03-04T05:06:07.000Z", id: "12345" });
});

test("microsecond timestamps from Postgres survive unchanged", () => {
  const c = { t: "2026-03-04T05:06:07.123456+00:00", id: ID };
  assert.deepEqual(decodeCursor(encodeCursor(c)), c);
});

test("malformed cursors decode to null", () => {
  for (const bad of [null, undefined, "", "!!!", "a".repeat(400), btoa("not json"), encodeCursor({ t: "garbage", id: ID }), encodeCursor({ t: "2026-01-01T00:00:00Z", id: "x'); drop" })]) {
    assert.equal(decodeCursor(bad as string | null), null);
  }
});

test("parseLimit", () => {
  assert.equal(parseLimit(null), DEFAULT_PAGE_SIZE);
  assert.equal(parseLimit("25"), 25);
  assert.equal(parseLimit("0"), null);
  assert.equal(parseLimit("101"), null);
  assert.equal(parseLimit("abc"), null);
  assert.equal(parseLimit("-3"), null);
});

test("olderThanFilter", () => {
  const f = olderThanFilter({ t: "2026-03-04T05:06:07.000Z", id: ID }, "updated_at");
  assert.equal(f, `updated_at.lt.2026-03-04T05:06:07.000Z,and(updated_at.eq.2026-03-04T05:06:07.000Z,id.lt.${ID})`);
});

test("pageOf returns a cursor only when there is another page", () => {
  const rows = Array.from({ length: 4 }, (_, i) => ({ t: `2026-01-0${4 - i}T00:00:00.000Z`, id: ID }));
  const page = pageOf(rows, 3, (r) => r);
  assert.equal(page.items.length, 3);
  assert.deepEqual(decodeCursor(page.nextCursor), rows[2]);
  assert.equal(pageOf(rows.slice(0, 3), 3, (r) => r).nextCursor, null);
});