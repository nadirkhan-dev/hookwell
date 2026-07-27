import { env } from "./env";

/**
 * Fixed-window in-memory rate limiter (docs/DECISIONS.md D6).
 *
 * Correct for the single-process design target. The clock is injectable so
 * behaviour around window boundaries is testable without sleeping, and the
 * interface is narrow enough that a Redis implementation can replace it for a
 * future multi-replica mode without touching call sites.
 */

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAt: number;
}

interface Window {
  count: number;
  resetAt: number;
}

export class RateLimiter {
  private readonly windows = new Map<string, Window>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  check(key: string): RateLimitResult {
    const now = this.now();
    const existing = this.windows.get(key);

    if (!existing || now >= existing.resetAt) {
      const resetAt = now + this.windowMs;
      this.windows.set(key, { count: 1, resetAt });
      this.sweep(now);
      return { allowed: true, remaining: this.limit - 1, resetAt };
    }

    if (existing.count >= this.limit) {
      return { allowed: false, remaining: 0, resetAt: existing.resetAt };
    }

    existing.count += 1;
    return { allowed: true, remaining: this.limit - existing.count, resetAt: existing.resetAt };
  }

  reset(key?: string): void {
    if (key === undefined) this.windows.clear();
    else this.windows.delete(key);
  }

  /** Drop expired windows so the map cannot grow without bound. */
  private sweep(now: number): void {
    if (this.windows.size < 1024) return;
    for (const [key, window] of this.windows) {
      if (now >= window.resetAt) this.windows.delete(key);
    }
  }
}

const globalRef = globalThis as typeof globalThis & {
  __hookwellLimiters?: { capture: RateLimiter; login: RateLimiter };
};

function limiters() {
  if (!globalRef.__hookwellLimiters) {
    globalRef.__hookwellLimiters = {
      capture: new RateLimiter(env.CAPTURE_RATE_LIMIT, 60_000),
      login: new RateLimiter(10, 60_000),
    };
  }
  return globalRef.__hookwellLimiters;
}

export const captureLimiter = () => limiters().capture;
export const loginLimiter = () => limiters().login;
