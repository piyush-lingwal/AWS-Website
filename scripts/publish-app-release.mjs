// ============================================================
// Publish an Android app release (inserts one row into public.app_releases)
// ============================================================
//
//   node --experimental-strip-types scripts/publish-app-release.mjs \
//     --version-name 1.0.0 --version-code 1 \
//     --url https://github.com/<owner>/SBG-Admin-App/releases/download/v1.0.0/sbg-admin-1.0.0.apk \
//     [--notes "What changed"] [--mandatory] [--announce] [--site-url https://...] [--dry-run]
//
// --dry-run validates the input and prints the row. It makes NO network call
// and needs no credentials. Without it the script talks to the LIVE database,
// so only run it after you have applied 20261122000001_app_devices_and_releases.sql
// and uploaded the APK to the app repo's GitHub Release.
//
// Needs (real run only):
//   SUPABASE_URL          e.g. https://<project>.supabase.co  (NEXT_PUBLIC_SUPABASE_URL also works)
//   SUPABASE_SECRET_KEY   the service-role / secret key. Never put it in a file in this repo.
//
// --announce then asks the website to push "SBG Admin <version> is available" to
// every registered device (POST /api/admin/app-releases/announce, idempotent per
// version code). It needs, as local shell variables only:
//   SITE_URL (or --site-url)  the deployed website, e.g. https://aws.example.org
//   SBG_ADMIN_TOKEN           a super admin access token (scripts/get-test-token.mjs), or
//   SBG_ADMIN_EMAIL + SBG_ADMIN_PASSWORD  plus SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY
// A failed announce never undoes the release; the script prints the retry command.
//
// Nothing is inserted unless validation passes. A duplicate --version-code is
// rejected by the database (unique) and the script exits non-zero.
//
// ============================================================
import { parseArgs } from "node:util";
import { validateReleaseInput } from "../lib/app/releases.ts";

const { values } = parseArgs({
  options: {
    "version-name": { type: "string" },
    "version-code": { type: "string" },
    url: { type: "string" },
    notes: { type: "string", default: "" },
    mandatory: { type: "boolean", default: false },
    announce: { type: "boolean", default: false },
    "site-url": { type: "string" },
    "dry-run": { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
  strict: true,
});

if (values.help) {
  console.log("Usage: node --experimental-strip-types scripts/publish-app-release.mjs --version-name 1.0.0 --version-code 1 --url https://... [--notes text] [--mandatory] [--announce] [--site-url https://...] [--dry-run]");
  process.exit(0);
}

const checked = validateReleaseInput({
  versionName: values["version-name"],
  versionCode: values["version-code"],
  downloadUrl: values.url,
  releaseNotes: values.notes,
  isMandatory: values.mandatory,
});
if (!checked.ok) {
  console.error(`Not published: ${checked.error}`);
  process.exit(1);
}

const row = {
  version_name: checked.value.versionName,
  version_code: checked.value.versionCode,
  download_url: checked.value.downloadUrl,
  release_notes: checked.value.releaseNotes || null,
  is_mandatory: checked.value.isMandatory,
  published_by: "scripts/publish-app-release.mjs",
};

if (values["dry-run"]) {
  console.log("DRY RUN: nothing was sent. Row that would be inserted:");
  console.log(JSON.stringify(row, null, 2));
  if (values.announce) {
    console.log("Then it would announce (no network call in a dry run):");
    console.log(JSON.stringify({ kind: "apk", versionCode: row.version_code }));
  }
  process.exit(0);
}

const baseUrl = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/+$/, "");
const key = process.env.SUPABASE_SECRET_KEY || "";
if (!baseUrl || !key) {
  console.error("Not published: set SUPABASE_URL and SUPABASE_SECRET_KEY (or use --dry-run).");
  process.exit(1);
}

const res = await fetch(`${baseUrl}/rest/v1/app_releases`, {
  method: "POST",
  headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", Prefer: "return=representation" },
  body: JSON.stringify(row),
});
const text = await res.text();
if (!res.ok) {
  console.error(`Not published: HTTP ${res.status} ${text}`);
  process.exit(1);
}
console.log(`Published ${row.version_name} (code ${row.version_code}).`);
if (values.announce) {
  await announce(row.version_code);
}

/** Best effort: the release is already published, so a failure only prints the retry command. */
async function announce(versionCode) {
  const site = (values["site-url"] || process.env.SITE_URL || "").replace(/\/+$/, "");
  const retry = `node --experimental-strip-types scripts/publish-app-release.mjs ... --announce (or POST /api/admin/app-releases/announce with {"kind":"apk","versionCode":${versionCode}})`;
  try {
    if (!site) throw new Error("set SITE_URL or --site-url");
    let token = process.env.SBG_ADMIN_TOKEN || "";
    if (!token) {
      const email = process.env.SBG_ADMIN_EMAIL;
      const password = process.env.SBG_ADMIN_PASSWORD;
      const pub = process.env.SUPABASE_PUBLISHABLE_KEY;
      if (!email || !password || !pub) throw new Error("set SBG_ADMIN_TOKEN, or SBG_ADMIN_EMAIL + SBG_ADMIN_PASSWORD + SUPABASE_PUBLISHABLE_KEY");
      const login = await fetch(`${baseUrl}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: { apikey: pub, "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const session = await login.json().catch(() => ({}));
      if (!login.ok || typeof session.access_token !== "string") throw new Error(`sign-in failed (HTTP ${login.status})`);
      token = session.access_token;
    }
    const response = await fetch(`${site}/api/admin/app-releases/announce`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "X-Client": "android", "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "apk", versionCode }),
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`HTTP ${response.status} ${json.error ?? ""}`.trim());
    const d = json.data ?? {};
    console.log(d.already ? "Already announced; nothing sent." : `Announced to ${d.created} of ${d.recipients} recipients.`);
  } catch (err) {
    console.error(`Announce failed: ${err instanceof Error ? err.message : err}`);
    console.error(`The release is published. Retry: ${retry}`);
  }
}