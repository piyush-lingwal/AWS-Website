// Run with:  npm test      (Node 22.6+, no extra dependencies)
import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_ANDROID_APP_REPO_URL, latestReleaseUrl, resolveAppRepoUrl } from "../../lib/app/install.ts";

test("resolveAppRepoUrl falls back to the default for empty or bad values", () => {
  for (const bad of [undefined, null, "", "  ", "not a url", "http://github.com/a/b", "https://github.com/a", "https://u:p@github.com/a/b", "javascript:alert(1)"]) {
    assert.equal(resolveAppRepoUrl(bad), DEFAULT_ANDROID_APP_REPO_URL, String(bad));
  }
});

test("resolveAppRepoUrl keeps a clean https repo URL", () => {
  assert.equal(resolveAppRepoUrl("https://github.com/org/app"), "https://github.com/org/app");
  assert.equal(resolveAppRepoUrl(" https://github.com/org/app/ "), "https://github.com/org/app");
  assert.equal(resolveAppRepoUrl("https://github.com/org/app.git"), "https://github.com/org/app");
});

test("latestReleaseUrl points at releases/latest", () => {
  assert.equal(latestReleaseUrl("https://github.com/org/app"), "https://github.com/org/app/releases/latest");
  assert.equal(latestReleaseUrl("junk"), `${DEFAULT_ANDROID_APP_REPO_URL}/releases/latest`);
});
