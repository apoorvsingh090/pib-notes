/**
 * rateLimit.ts — dependency-free fixed-window rate limiter for /api/chat.
 *
 * Protects the (possibly free-tier) LLM quota from scripted abuse. State is
 * in-memory per server instance: exact on a single-instance deploy (Docker /
 * VPS), approximate on serverless (Vercel) where each warm instance keeps
 * its own buckets — still stops naive loops, and costs nothing. For strict
 * global limits on serverless, back this with Upstash Redis later.
 *
 * Tunables (read per request, so redeploy/restart picks up changes):
 *   RATE_LIMIT_MAX         requests per IP per window (default 20)
 *   RATE_LIMIT_WINDOW_MS   window length in ms      (default 60000)
 */

export interface RateLimitResult {
  ok: boolean;
  limit: number;
  remaining: number;
  /** Seconds until the current window resets (0 when ok). */
  retryAfterSec: number;
  resetAt: number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

export class FixedWindowRateLimiter {
  private buckets = new Map<string, Bucket>();
  private readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  check(key: string, limit: number, windowMs: number): RateLimitResult {
    const t = this.now();
    // Opportunistically sweep expired buckets so the map can't grow forever.
    if (this.buckets.size > 10_000) {
      for (const [k, b] of this.buckets) if (t >= b.resetAt) this.buckets.delete(k);
    }

    let bucket = this.buckets.get(key);
    if (!bucket || t >= bucket.resetAt) {
      bucket = { count: 0, resetAt: t + windowMs };
      this.buckets.set(key, bucket);
    }

    if (bucket.count >= limit) {
      return {
        ok: false,
        limit,
        remaining: 0,
        retryAfterSec: Math.max(1, Math.ceil((bucket.resetAt - t) / 1000)),
        resetAt: bucket.resetAt,
      };
    }

    bucket.count += 1;
    return {
      ok: true,
      limit,
      remaining: limit - bucket.count,
      retryAfterSec: 0,
      resetAt: bucket.resetAt,
    };
  }

  reset(key?: string): void {
    if (key) this.buckets.delete(key);
    else this.buckets.clear();
  }
}

/** Best-effort client IP from proxy headers (Vercel sets x-forwarded-for). */
export function clientIpFromHeaders(headers: Headers): string {
  const cf = headers.get("cf-connecting-ip");
  if (cf) return cf.trim().slice(0, 128) || "unknown";
  const real = headers.get("x-real-ip");
  if (real) return real.trim().slice(0, 128) || "unknown";
  const fwd = headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim().slice(0, 128) || "unknown";
  return "unknown";
}

function envInt(name: string, fallback: number, min: number, max: number): number {
  const n = parseInt(process.env[name] || "", 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

const sharedLimiter = new FixedWindowRateLimiter();

/** Shared limiter used by /api/chat. Limits read from env per request. */
export function checkChatRateLimit(key: string): RateLimitResult {
  const limit = envInt("RATE_LIMIT_MAX", 20, 1, 10_000);
  const windowMs = envInt("RATE_LIMIT_WINDOW_MS", 60_000, 1_000, 3_600_000);
  return sharedLimiter.check(key, limit, windowMs);
}
