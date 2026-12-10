/**
 * Fixed-window rate limiting. In memory, per API process: enough for one
 * instance; Assessment 07 moves the counters to Redis so they are shared.
 */
import { AppError } from "./errors.js";

export type RateLimitRule = { limit: number; windowMs: number };
export type RateLimitResult = { allowed: boolean; remaining: number; retryAfterSeconds: number };

export interface RateLimiter {
  consume(key: string, rule: RateLimitRule, now?: number): RateLimitResult;
  reset(key: string): void;
}

export class MemoryRateLimiter implements RateLimiter {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();

  consume(key: string, { limit, windowMs }: RateLimitRule, now = Date.now()): RateLimitResult {
    let w = this.windows.get(key);
    if (!w || w.resetAt <= now) {
      w = { count: 0, resetAt: now + windowMs };
      this.windows.set(key, w);
      if (this.windows.size > 50_000) this.sweep(now);
    }
    w.count += 1;
    return { allowed: w.count <= limit, remaining: Math.max(0, limit - w.count), retryAfterSeconds: Math.ceil((w.resetAt - now) / 1000) };
  }

  reset(key: string) {
    this.windows.delete(key);
  }

  private sweep(now: number) {
    for (const [k, w] of this.windows) if (w.resetAt <= now) this.windows.delete(k);
  }
}

/** Throws 429 with a Retry-After hint when the key is over its limit. */
export function enforce(limiter: RateLimiter, key: string, rule: RateLimitRule, message: string) {
  const result = limiter.consume(key, rule);
  if (!result.allowed) throw new AppError("RATE_LIMITED", message, undefined, { retryAfterSeconds: result.retryAfterSeconds });
  return result;
}
