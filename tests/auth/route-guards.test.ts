// Run with:  npm test
// Static scan: every app/api/**/route.ts handler must be guarded, or be on the
// reviewed allowlist of public routes below.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const API_DIR = join(import.meta.dirname, "..", "..", "app", "api");

/**
 * Routes that are intentionally NOT behind requireAdmin()/requireRole().
 * Anything new under app/api that is not under admin/ or media/ must be added
 * here WITH a reason, which forces a review.
 */
const PUBLIC_ROUTES: Record<string, string> = {
  "attendance/route.ts": "Students submit attendance on the public form; gated by portal_config.",
  "attendance/config/route.ts": "Public read of whether attendance is open.",
  "certificate/generate/route.ts": "Public self-service certificate generation after attendance; validates input server-side.",
  "certificate/verify/[certificateId]/route.ts": "Public certificate verification (re-exports /api/verify).",
  "certificates/[certificateId]/route.ts": "Public certificate PDF download by unguessable id.",
  "chat/route.ts": "Public website chatbot.",
  "cron/media-cleanup/route.ts": "Protected by CRON_SECRET via checkCronAuth(), not a user session.",
  "cron/notifications/route.ts": "Protected by CRON_SECRET via checkCronAuth(), not a user session.",
  "events/route.ts": "Public list of events for the website.",
  "recruitment-status/route.ts": "Public flag: are registrations open.",
  "register/route.ts": "Public recruitment registration form.",
  "team-members/route.ts": "Public team page data.",
  "verify/[certificateId]/route.ts": "Public certificate verification.",
};

/**
 * Public routes of the Android app API. They may not exist yet (the route is added
 * in a later feature), so they are not required to be present.
 */
const PUBLIC_APP_ROUTES: Record<string, string> = {
  "app/config/route.ts": "Latest and minimum app version; the app reads it before sign-in. Cached 60 s.",
};

const GUARD = /require(Admin|Role)\(/;
const EARLY_WORK = /request\.(json|formData|text)\(|getAdminClient\(|\.from\(|createClient\(/;

function findRoutes(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...findRoutes(full));
    else if (name === "route.ts") out.push(full);
  }
  return out;
}

/** admin/, media/ and app/ are guarded by folder, except the public app routes. */
function isGuardedFolder(relPath: string): boolean {
  if (relPath in PUBLIC_APP_ROUTES) return false;
  return relPath.startsWith("admin/") || relPath.startsWith("media/") || relPath.startsWith("app/");
}

function rel(file: string): string {
  return relative(API_DIR, file).split(sep).join("/");
}

/** Splits a route file into the source of each exported HTTP handler. */
function handlers(src: string): { method: string; body: string }[] {
  const re = /export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b/g;
  const found = [...src.matchAll(re)];
  return found.map((m, i) => ({
    method: m[1],
    body: src.slice(m.index!, i + 1 < found.length ? found[i + 1].index! : src.length),
  }));
}

const routes = findRoutes(API_DIR).map((f) => ({ rel: rel(f), src: readFileSync(f, "utf8") }));

test("the scan finds the API routes", () => {
  assert.ok(routes.length > 20);
});

test("every allowlisted public route still exists", () => {
  const existing = new Set(routes.map((r) => r.rel));
  for (const key of Object.keys(PUBLIC_ROUTES)) {
    assert.ok(existing.has(key), `allowlist entry has no route file: ${key}`);
  }
});

test("every route is in a guarded folder or on a public allowlist", () => {
  for (const r of routes) {
    const guarded = isGuardedFolder(r.rel);
    assert.ok(
      guarded || r.rel in PUBLIC_ROUTES || r.rel in PUBLIC_APP_ROUTES,
      `${r.rel} is neither guarded by folder nor allowlisted as public`
    );
  }
});

test("guarded-folder handlers call their guard before doing any work", () => {
  for (const r of routes.filter((x) => isGuardedFolder(x.rel))) {
    const hs = handlers(r.src);
    assert.ok(hs.length > 0, `${r.rel} exports no handler`);
    for (const h of hs) {
      const guardAt = h.body.search(GUARD);
      assert.ok(guardAt >= 0, `${r.rel} ${h.method} has no requireAdmin()/requireRole()`);
      const work = h.body.search(EARLY_WORK);
      assert.ok(
        work < 0 || guardAt < work,
        `${r.rel} ${h.method} does work before its auth guard`
      );
    }
  }
});

test("admin/ handlers use requireAdmin or requireRole, never an inline cookie getUser", () => {
  for (const r of routes.filter((x) => x.rel.startsWith("admin/"))) {
    assert.ok(!/auth\.getUser\(/.test(r.src), `${r.rel} authenticates inline instead of using the guard`);
  }
});

test("the cron route checks the cron secret", () => {
  const cron = routes.find((r) => r.rel === "cron/media-cleanup/route.ts")!;
  assert.match(cron.src, /checkCronAuth\(/);
});

test("admin-users route is super-admin-only on every handler", () => {
  const route = routes.find((r) => r.rel === "admin/admin-users/route.ts");
  assert.ok(route, "admin/admin-users/route.ts is missing");
  const hs = handlers(route.src);
  assert.deepEqual(hs.map((h) => h.method).sort(), ["GET", "POST"]);
  for (const h of hs) {
    assert.match(h.body, /requireRole\(SUPER_ADMIN_ONLY\)/, `${h.method} must require SUPER_ADMIN_ONLY`);
    assert.ok(!/allowPasswordChangePending/.test(h.body), `${h.method} must not skip the password-change gate`);
  }
});

test("admin-users POST never logs or audits the temporary password and rolls back on failure", () => {
  const route = routes.find((r) => r.rel === "admin/admin-users/route.ts")!;
  const post = handlers(route.src).find((h) => h.method === "POST")!;
  assert.ok(!/console\.\w+\([^)]*(password|temporaryPassword)/i.test(post.body), "password reaches a log call");
  const audits = [...post.body.matchAll(/recordAudit\([\s\S]*?\}\);/g)].map((m) => m[0]);
  assert.ok(audits.length > 0 && audits.every((a) => !/assword/.test(a)), "password reaches audit metadata");
  assert.match(post.body, /must_change_password:\s*true/);
  assert.match(post.body, /auth\.admin\.deleteUser\(/);
});
