// ============================================================
// Registration state for server code (cached for 10 s)
// ============================================================
//
// The ONLY place that reads public.site_config key "recruitment_status".
// Used by /api/register, /api/recruitment-status, the Kio chatbot and both
// admin UIs. When the row is missing or unreadable, the environment variable
// NEXT_PUBLIC_RECRUITMENT_STATUS (via config/recruitment.ts) is the fallback.
//
// The settings are cached; the status is recomputed on every call, so the
// end date takes effect on time without waiting for a cache refresh.
//
// ============================================================
import { getAdminClient } from "@/lib/supabase/admin";
import { RECRUITMENT_CONFIG } from "@/config/recruitment";
import {
  normalizeSettings,
  resolveRecruitmentStatus,
  toStoredValue,
  type RecruitmentSettings,
  type RecruitmentStatus,
} from "./resolve";

export const RECRUITMENT_KEY = "recruitment_status";
const CACHE_TTL_MS = 10_000;

export interface RecruitmentState extends RecruitmentSettings {
  status: RecruitmentStatus;
  /** Where the settings came from. "environment" means there is no site_config row yet. */
  source: "database" | "environment";
  updatedAt: string | null;
  updatedBy: string | null;
}

type Loaded = Omit<RecruitmentState, "status">;
let cache: { at: number; loaded: Loaded } | null = null;

const envFallback = (): RecruitmentSettings => ({
  statusMode: RECRUITMENT_CONFIG.statusMode,
  registrationStartDate: RECRUITMENT_CONFIG.registrationStartDate,
  registrationEndDate: RECRUITMENT_CONFIG.registrationEndDate,
});

export function invalidateRecruitmentCache(): void {
  cache = null;
}

async function load(): Promise<Loaded> {
  const fallback = envFallback();
  const db = getAdminClient();
  if (!db) return { ...fallback, source: "environment", updatedAt: null, updatedBy: null };
  try {
    const { data, error } = await db
      .from("site_config")
      .select("value, updated_at, updated_by")
      .eq("key", RECRUITMENT_KEY)
      .maybeSingle();
    if (error || !data?.value) {
      if (error) console.warn("[recruitment] site_config unavailable, using environment fallback:", error.message);
      return { ...fallback, source: "environment", updatedAt: null, updatedBy: null };
    }
    return {
      ...normalizeSettings(data.value, fallback),
      source: "database",
      updatedAt: (data.updated_at as string | null) ?? null,
      updatedBy: (data.updated_by as string | null) ?? null,
    };
  } catch (err) {
    console.warn("[recruitment] site_config read failed, using environment fallback:", err instanceof Error ? err.message : err);
    return { ...fallback, source: "environment", updatedAt: null, updatedBy: null };
  }
}

export async function getRecruitmentState(now: Date = new Date()): Promise<RecruitmentState> {
  if (!cache || now.getTime() - cache.at >= CACHE_TTL_MS) {
    cache = { at: now.getTime(), loaded: await load() };
  }
  return { ...cache.loaded, status: resolveRecruitmentStatus(cache.loaded, now) };
}

export async function isRegistrationOpen(): Promise<boolean> {
  return (await getRecruitmentState()).status === "open";
}

/** Writes the settings row (merging with what is stored) and drops the cache. Returns an error text or null. */
export async function saveRecruitmentSettings(settings: RecruitmentSettings, userId: string): Promise<string | null> {
  const db = getAdminClient();
  if (!db) return "Database client unavailable.";
  const { error } = await db.from("site_config").upsert(
    { key: RECRUITMENT_KEY, value: toStoredValue(settings), updated_at: new Date().toISOString(), updated_by: userId },
    { onConflict: "key" }
  );
  invalidateRecruitmentCache();
  if (error) {
    console.error("[recruitment] save failed:", error);
    return "Could not save the registration setting. Has the site_config migration been applied?";
  }
  return null;
}