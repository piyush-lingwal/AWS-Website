// ============================================================
// Android app install links — PURE logic, unit-tested.
// ============================================================
// The admin app is distributed as an APK attached to a GitHub Release of the
// app repository. The repository URL comes from NEXT_PUBLIC_ANDROID_APP_REPO_URL
// and falls back to the default below. Only https GitHub-style URLs are used.
// ============================================================
export const DEFAULT_ANDROID_APP_REPO_URL = "https://github.com/piyushrawat-dev/SBG-App";

/** Normalised https repo URL without a trailing slash or `.git`, or the default when the value is unusable. */
export function resolveAppRepoUrl(raw: string | undefined | null): string {
  const value = (raw ?? "").trim();
  if (!value) return DEFAULT_ANDROID_APP_REPO_URL;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return DEFAULT_ANDROID_APP_REPO_URL;
    const path = url.pathname.replace(/\/+$/, "").replace(/\.git$/, "");
    if (!/^\/[^/]+\/[^/]+$/.test(path)) return DEFAULT_ANDROID_APP_REPO_URL;
    return `${url.origin}${path}`;
  } catch {
    return DEFAULT_ANDROID_APP_REPO_URL;
  }
}

/** The page that always shows the newest release and its APK. */
export function latestReleaseUrl(repoUrl: string): string {
  return `${resolveAppRepoUrl(repoUrl)}/releases/latest`;
}
