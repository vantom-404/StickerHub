// Per-isolate in-memory token-bucket rate limiting (v18).
//
// HONEST LIMITATION: this state lives in one isolate's memory, so it is
// NOT a global limit — a burst spread across Cloudflare's many isolates
// can exceed it. It stops casual abuse and single-source floods; the
// global backstop is a Cloudflare dashboard rate-limit rule (a manual
// step, not part of this Worker change).
//
// Buckets are keyed by the string alone: callers MUST namespace the key
// per bucket (e.g. `write:user:<id>`, `admin:user:<id>`, `link:ip:<ip>`),
// so that different limits never share — and drain — each other's tokens.

const WINDOW_MS = 60_000;
const MAX_BUCKETS = 5000;

interface Bucket {
  tokens: number;
  updatedAt: number;
}

const buckets = new Map<string, Bucket>();

export interface RateLimitResult {
  allowed: boolean;
  /** Seconds the caller should wait before retrying (0 when allowed). */
  retryAfterSec: number;
}

export function checkRateLimit(key: string, limitPerMinute: number): RateLimitResult {
  const now = Date.now();
  let bucket = buckets.get(key);
  if (!bucket) {
    bucket = { tokens: limitPerMinute, updatedAt: now };
    buckets.set(key, bucket);
  }
  const elapsed = Math.max(0, now - bucket.updatedAt);
  bucket.tokens = Math.min(limitPerMinute, bucket.tokens + (elapsed / WINDOW_MS) * limitPerMinute);
  bucket.updatedAt = now;
  if (bucket.tokens >= 1) {
    bucket.tokens -= 1;
    return { allowed: true, retryAfterSec: 0 };
  }
  const retryAfterSec = Math.max(1, Math.ceil(((1 - bucket.tokens) / limitPerMinute) * 60));
  if (buckets.size > MAX_BUCKETS) {
    // Prune buckets idle for > 10 minutes so the map stays bounded.
    for (const [k, v] of buckets) {
      if (now - v.updatedAt > 10 * WINDOW_MS) buckets.delete(k);
    }
  }
  return { allowed: false, retryAfterSec };
}

/** Client IP from Cloudflare's header; null when absent (e.g. local dev). */
export function clientIp(request: Request): string | null {
  return request.headers.get("cf-connecting-ip")?.trim() || null;
}

export function rateLimitKeyForIp(request: Request): string {
  return `ip:${clientIp(request) ?? "unknown"}`;
}

export function rateLimitKeyForUserOrIp(request: Request, userId: string | null): string {
  return userId ? `user:${userId}` : rateLimitKeyForIp(request);
}
