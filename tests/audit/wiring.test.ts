// Run with:  npm test
// Static scan: every mutating (POST/PUT/PATCH/DELETE) handler under
// app/api/admin and app/api/media must call recordAudit(), or be on the
// reviewed allowlist below with a reason.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { AUDIT_ACTIONS, isAuditAction } from "../../lib/audit/actions.ts";

const API_DIR = join(import.meta.dirname, "..", "..", "app", "api");

/** "<route> <METHOD>" -> why no audit row is written. */
const NOT_AUDITED: Record<string, string> = {
  "media/uploads/init/route.ts POST":
    "Only plans an upload and issues presigned URLs. The upload is audited once, at uploads/complete, when it is accepted.",
};

function findRoutes(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...findRoutes(full));
    else if (name === "route.ts") out.push(full);
  }
  return out;
}

function handlers(src: string): { method: string; body: string }[] {
  const re = /export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b/g;
  const found = [...src.matchAll(re)];
  return found.map((m, i) => ({
    method: m[1],
    body: src.slice(m.index!, i + 1 < found.length ? found[i + 1].index! : src.length),
  }));
}

const routes = findRoutes(API_DIR)
  .map((f) => ({ rel: relative(API_DIR, f).split(sep).join("/"), src: readFileSync(f, "utf8") }))
  .filter((r) => r.rel.startsWith("admin/") || r.rel.startsWith("media/"));

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

test("every mutating admin/media handler records an audit entry", () => {
  let checked = 0;
  for (const r of routes) {
    for (const h of handlers(r.src)) {
      if (!MUTATING.has(h.method)) continue;
      const key = `${r.rel} ${h.method}`;
      if (key in NOT_AUDITED) continue;
      checked++;
      assert.match(h.body, /recordAudit\(/, `${key} does not call recordAudit()`);
    }
  }
  assert.ok(checked >= 25, `only ${checked} handlers checked; the scan looks broken`);
});

test("allowlist entries still point at real mutating handlers", () => {
  for (const key of Object.keys(NOT_AUDITED)) {
    const [rel, method] = key.split(" ");
    const route = routes.find((r) => r.rel === rel);
    assert.ok(route, `no route file for allowlist entry ${key}`);
    assert.ok(handlers(route!.src).some((h) => h.method === method), `${rel} has no ${method} handler`);
  }
});

test("every action passed to recordAudit exists in the catalogue", () => {
  const used = new Set<string>();
  for (const r of routes) {
    for (const m of r.src.matchAll(/action:\s*"([a-z_]+\.[a-z_]+)"/g)) used.add(m[1]);
  }
  assert.ok(used.size > 20);
  for (const a of used) assert.ok(isAuditAction(a), `unknown audit action: ${a}`);
});

test("every catalogue action is used by some handler (or reserved on purpose)", () => {
  const used = new Set<string>();
  for (const r of routes) {
    for (const m of r.src.matchAll(/action:\s*"([a-z_]+\.[a-z_]+)"/g)) used.add(m[1]);
  }
  for (const a of Object.keys(AUDIT_ACTIONS)) assert.ok(used.has(a), `catalogue action never recorded: ${a}`);
});

test("no handler records a password or token in audit metadata", () => {
  for (const r of routes) {
    for (const m of r.src.matchAll(/recordAudit\([\s\S]*?\n\s*\}\);/g)) {
      assert.doesNotMatch(m[0], /temporaryPassword|newPassword|currentPassword|password:|accessToken/i, `${r.rel} audits a secret`);
    }
  }
});
