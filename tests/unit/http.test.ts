import { describe, expect, it } from "vitest";
import {
  clientIp,
  collectHeaders,
  isHopByHopHeader,
  isTextualContentType,
  outboundHeaders,
} from "@/lib/http";

describe("header handling", () => {
  it("identifies connection-specific headers", () => {
    for (const name of ["Host", "content-length", "Connection", "transfer-encoding", "TE"]) {
      expect(isHopByHopHeader(name), name).toBe(true);
    }
    for (const name of ["content-type", "x-signature", "authorization"]) {
      expect(isHopByHopHeader(name), name).toBe(false);
    }
  });

  it("drops unsafe headers when building an outbound request", () => {
    const headers = outboundHeaders([
      ["host", "victim.test"],
      ["content-length", "42"],
      ["x-stripe-signature", "t=1,v1=abc"],
    ]);
    expect(headers.get("host")).toBeNull();
    expect(headers.get("content-length")).toBeNull();
    expect(headers.get("x-stripe-signature")).toBe("t=1,v1=abc");
  });

  it("skips headers whose value would inject a new line", () => {
    // Header injection via a replayed payload must not become a real header.
    const headers = outboundHeaders([
      ["x-good", "fine"],
      ["x-evil", "a\r\nX-Injected: yes"],
      ["bad name", "value"],
    ]);
    expect(headers.get("x-good")).toBe("fine");
    expect(headers.get("x-injected")).toBeNull();
  });

  it("preserves duplicate headers as separate evidence", () => {
    const source = new Headers();
    source.append("set-cookie", "a=1");
    source.append("x-trace", "one");
    const pairs = collectHeaders(source);
    expect(pairs.some(([name]) => name === "x-trace")).toBe(true);
  });
});

describe("client IP extraction", () => {
  it("prefers the first hop of x-forwarded-for", () => {
    const request = new Request("http://x.test", {
      headers: { "x-forwarded-for": "203.0.113.9, 10.0.0.1" },
    });
    expect(clientIp(request)).toBe("203.0.113.9");
  });

  it("falls back through the common proxy headers", () => {
    expect(
      clientIp(new Request("http://x.test", { headers: { "x-real-ip": "198.51.100.2" } })),
    ).toBe("198.51.100.2");
    expect(clientIp(new Request("http://x.test"))).toBeNull();
  });
});

describe("content type classification", () => {
  it("treats text and structured text as UTF-8", () => {
    for (const type of [
      "application/json",
      "application/json; charset=utf-8",
      "text/plain",
      "text/xml",
      "application/x-www-form-urlencoded",
      null,
    ]) {
      expect(isTextualContentType(type), String(type)).toBe(true);
    }
  });

  it("treats binary media as non-text", () => {
    for (const type of ["image/png", "application/octet-stream", "application/pdf", "audio/mpeg"]) {
      expect(isTextualContentType(type), type).toBe(false);
    }
  });
});
