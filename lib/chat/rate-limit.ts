// ============================================================
// Kio chat — rate limiting (PURE)
// ============================================================
// A sliding-window counter kept in memory. On Amplify each server instance has
// its own memory, so this is a per-instance limit: it stops one person
// hammering the bot and acts as a cost fuse, but it is not a hard cap. The hard
// cap belongs in AWS: a Budgets alarm plus the Bedrock quota for the model.
// ============================================================

export type LimitResult = { ok: true } | { ok: false; retryAfterSec: number };

export interface RateLimiter {
  check(key: string, now?: number): LimitResult;
}

export function createRateLimiter(opts: { windowMs: number; max: number; maxKeys?: number }): RateLimiter {
  const { windowMs, max, maxKeys = 5_000 } = opts;
  const hits = new Map<string, number[]>();

  function sweep(now: number) {
    for (const [k, list] of hits) {
      if (list.length === 0 || list[list.length - 1] <= now - windowMs) hits.delete(k);
    }
    // Still too many keys (a flood of distinct clients): drop the oldest inserted.
    while (hits.size > maxKeys) {
      const first = hits.keys().next().value;
      if (first === undefined) break;
      hits.delete(first);
    }
  }

  return {
    check(key, now = Date.now()) {
      const list = (hits.get(key) ?? []).filter((t) => t > now - windowMs);
      if (list.length >= max) {
        hits.set(key, list);
        return { ok: false, retryAfterSec: Math.max(1, Math.ceil((list[0] + windowMs - now) / 1000)) };
      }
      list.push(now);
      hits.set(key, list);
      if (hits.size > maxKeys) sweep(now);
      return { ok: true };
    },
  };
}

/** Strip a port from "1.2.3.4:5678" or "[2001:db8::1]:5678"; leave a bare address alone. */
function stripPort(addr: string): string {
  const a = addr.trim();
  const v6 = a.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (v6) return v6[1];
  if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(a)) return a.slice(0, a.lastIndexOf(":"));
  return a;
}

/**
 * Who is calling. CloudFront's viewer address is set by AWS, so it cannot be
 * forged; x-forwarded-for can be, so only its last hop is used as a fallback.
 */
export function clientKey(headers: { get(name: string): string | null }): string {
  const viewer = headers.get("cloudfront-viewer-address");
  if (viewer) return stripPort(viewer);
  const real = headers.get("x-real-ip");
  if (real) return stripPort(real);
  const fwd = headers.get("x-forwarded-for");
  if (fwd) {
    const hops = fwd.split(",").map((s) => s.trim()).filter(Boolean);
    if (hops.length) return stripPort(hops[hops.length - 1]);
  }
  return "unknown";
}
