import { describe, expect, it } from "vitest";
import { isValidSlug, newEndpointId, newRequestId, newSlug } from "@/lib/ids";

describe("identifiers", () => {
  it("prefixes ids so they are self-describing in logs", () => {
    expect(newEndpointId()).toMatch(/^ep_[0-9a-zA-Z]{10}$/);
    expect(newRequestId()).toMatch(/^rq_[0-9a-z]{8}[0-9A-Za-z]{7}$/);
  });

  it("does not repeat ids across a large sample", () => {
    const ids = new Set(Array.from({ length: 5000 }, newRequestId));
    expect(ids.size).toBe(5000);
  });

  it("generates readable, URL-safe slugs", () => {
    for (let i = 0; i < 200; i += 1) {
      const slug = newSlug();
      expect(slug).toMatch(/^[a-z]+-[a-z]+-[0-9a-f]{4}$/);
      expect(isValidSlug(slug)).toBe(true);
      expect(encodeURIComponent(slug)).toBe(slug);
    }
  });

  it("rejects slugs that would be ambiguous in a URL path", () => {
    for (const bad of [
      "",
      "a",
      "-leading",
      "trailing-",
      "has space",
      "Upper",
      "sla/sh",
      "..",
      "a".repeat(70),
    ]) {
      expect(isValidSlug(bad)).toBe(false);
    }
  });

  it("generates strictly increasing request ids, including within one millisecond", () => {
    // A burst of captures shares a millisecond; ids must still sort by arrival.
    const ids = Array.from({ length: 2000 }, newRequestId);
    const sorted = [...ids].sort();
    expect(ids).toEqual(sorted);

    for (let i = 1; i < ids.length; i += 1) {
      expect(ids[i]! > ids[i - 1]!, `${ids[i - 1]} -> ${ids[i]}`).toBe(true);
    }
  });

  it("keeps a random tail so ids stay unguessable", () => {
    const tails = new Set(Array.from({ length: 500 }, () => newRequestId().slice(-4)));
    expect(tails.size).toBeGreaterThan(400);
  });

  it("uses the whole base62 alphabet rather than a biased subset", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 3000; i += 1) {
      for (const char of newEndpointId().slice(3)) seen.add(char);
    }
    // Rejection sampling should reach essentially every symbol.
    expect(seen.size).toBeGreaterThan(60);
  });
});
