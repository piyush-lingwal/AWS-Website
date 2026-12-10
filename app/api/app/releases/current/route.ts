// ============================================================
// GET /api/app/releases/current — latest release for the signed-in app
// ============================================================
//
// Same data as /api/app/config plus whether THIS build (X-App-Build) is behind.
//
// ============================================================
import { requireRole } from "@/lib/auth/require-role";
import { MEDIA_PORTAL_ROLES } from "@/lib/auth/roles";
import { loadAppConfig } from "@/lib/app/gate";
import { ok } from "@/lib/app/http";

export const dynamic = "force-dynamic";

export async function GET() {
  const auth = await requireRole(MEDIA_PORTAL_ROLES, { allowPasswordChangePending: true });
  if (!auth.ok) return auth.response;

  const config = (await loadAppConfig()) ?? { latest: null, minimumVersionCode: null };
  const build = auth.session.auth.appBuild;
  const latest = config.latest;
  return ok({
    ...config,
    currentBuild: build,
    updateAvailable: !!latest && build !== null && build < latest.versionCode,
    updateRequired: config.minimumVersionCode !== null && build !== null && build < config.minimumVersionCode,
  });
}