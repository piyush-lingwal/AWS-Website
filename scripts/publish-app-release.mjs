// ============================================================
// Publish an Android app release (inserts one row into public.app_releases)
// ============================================================
//
//   node --experimental-strip-types scripts/publish-app-release.mjs \
//     --version-name 1.0.0 --version-code 1 \
//     --url https://github.com/<owner>/SBG-Admin-App/releases/download/v1.0.0/sbg-admin-1.0.0.apk \
//     [--notes "What changed"] [--mandatory] [--dry-run]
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
    "dry-run": { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
  strict: true,
});

if (values.help) {
  console.log("Usage: node --experimental-strip-types scripts/publish-app-release.mjs --version-name 1.0.0 --version-code 1 --url https://... [--notes text] [--mandatory] [--dry-run]");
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