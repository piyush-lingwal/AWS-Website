// Run with:  npm test
// Static scan: every notification type in the catalogue is triggered by some
// route handler, and every type a handler triggers exists in the catalogue.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { NOTIFICATION_TYPE_LIST, isNotificationType } from "../../lib/notifications/catalogue.ts";

const API_DIR = join(import.meta.dirname, "..", "..", "app", "api");

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...files(full));
    else if (name === "route.ts") out.push(full);
  }
  return out;
}

const used = new Set<string>();
for (const f of files(API_DIR)) {
  const src = readFileSync(f, "utf8");
  for (const m of src.matchAll(/notifyEvent\(\{\s*type:\s*"([a-z_]+)"/g)) used.add(m[1]);
}

test("every triggered notification type exists in the catalogue", () => {
  assert.ok(used.size >= 8);
  for (const t of used) assert.ok(isNotificationType(t), `unknown notification type: ${t}`);
});

test("every catalogue type is triggered somewhere", () => {
  for (const t of NOTIFICATION_TYPE_LIST) assert.ok(used.has(t), `notification type never triggered: ${t}`);
});