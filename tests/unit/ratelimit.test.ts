import { describe, expect, it } from "vitest";
import { RateLimiter } from "@/lib/ratelimit";

describe("rate limiter", () => {
  it("allows exactly the configured number of requests per window", () => {
    const now = 1_000;
    const limiter = new RateLimiter(3, 60_000, () => now);

    expect(limiter.check("a").allowed).toBe(true);
    expect(limiter.check("a").allowed).toBe(true);
    const third = limiter.check("a");
    expect(third.allowed).toBe(true);
    expect(third.remaining).toBe(0);
    expect(limiter.check("a").allowed).toBe(false);
  });

  it("keys are independent", () => {
    const limiter = new RateLimiter(1, 60_000, () => 0);
    expect(limiter.check("a").allowed).toBe(true);
    expect(limiter.check("b").allowed).toBe(true);
    expect(limiter.check("a").allowed).toBe(false);
  });

  it("opens a fresh window once the old one expires", () => {
    let now = 0;
    const limiter = new RateLimiter(1, 1_000, () => now);

    expect(limiter.check("a").allowed).toBe(true);
    expect(limiter.check("a").allowed).toBe(false);

    now = 999;
    expect(limiter.check("a").allowed).toBe(false);

    now = 1_000;
    expect(limiter.check("a").allowed).toBe(true);
  });

  it("reports when the current window resets", () => {
    const limiter = new RateLimiter(1, 5_000, () => 10_000);
    expect(limiter.check("a").resetAt).toBe(15_000);
    expect(limiter.check("a").resetAt).toBe(15_000);
  });

  it("reset clears one key or all of them", () => {
    const limiter = new RateLimiter(1, 60_000, () => 0);
    limiter.check("a");
    limiter.check("b");

    limiter.reset("a");
    expect(limiter.check("a").allowed).toBe(true);
    expect(limiter.check("b").allowed).toBe(false);

    limiter.reset();
    expect(limiter.check("b").allowed).toBe(true);
  });
});
