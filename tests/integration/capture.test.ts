import { beforeEach, describe, expect, it } from "vitest";
import { handleCapture } from "@/app/h/[slug]/route";
import { captureLimiter } from "@/lib/ratelimit";
import { createEndpoint, getRequest, listRequests } from "@/lib/repo";
import { ctx, captureUrl, seedTenant } from "../helpers";
import type { Endpoint } from "@/lib/types";

/**
 * Exercises the capture route as the App Router calls it: a real Request, a
 * real params promise, a real SQLite write. Covers FR-C1 … FR-C10.
 */

let endpoint: Endpoint;
const { project } = seedTenant();
const PROJECT_ID = project.id;

beforeEach(() => {
  endpoint = createEndpoint(PROJECT_ID, "capture tests");
  captureLimiter().reset();
});

async function send(init: RequestInit & { query?: string } = {}) {
  const { query = "", ...requestInit } = init;
  const request = new Request(captureUrl(endpoint.slug, query), {
    method: "POST",
    ...requestInit,
  });
  return handleCapture(request, ctx({ slug: endpoint.slug }));
}

describe("capture — accepted traffic", () => {
  it("stores a JSON payload and acknowledges with the request id", async () => {
    const response = await send({
      headers: { "content-type": "application/json", "x-stripe-signature": "t=1,v1=abc" },
      body: JSON.stringify({ event: "invoice.paid", amount: 4200 }),
    });

    expect(response.status).toBe(200);
    const body: { ok: boolean; id: string } = await response.json();
    expect(body.ok).toBe(true);
    expect(body.id).toMatch(/^rq_/);
    expect(response.headers.get("x-hookwell-request-id")).toBe(body.id);

    const stored = getRequest(body.id);
    expect(stored?.method).toBe("POST");
    expect(stored?.path).toBe(`/h/${endpoint.slug}`);
    expect(stored?.bodyEncoding).toBe("utf8");
    expect(JSON.parse(stored!.body)).toEqual({ event: "invoice.paid", amount: 4200 });
    expect(stored?.contentType).toBe("application/json");
    expect(stored?.sizeBytes).toBeGreaterThan(0);
  });

  it("captures every header the server received", async () => {
    const headers = new Headers();
    headers.append("content-type", "application/json");
    headers.append("x-trace", "first");
    headers.append("x-stripe-signature", "t=1,v1=abc");

    const response = await send({ headers, body: "{}" });
    const { id }: { id: string } = await response.json();
    const stored = getRequest(id)!;

    const map = new Map(stored.headers);
    expect(map.get("x-trace")).toBe("first");
    expect(map.get("x-stripe-signature")).toBe("t=1,v1=abc");
    expect(map.get("content-type")).toBe("application/json");
  });

  it("joins repeated headers the way the HTTP runtime does", async () => {
    // The Fetch Headers interface merges duplicates per RFC 9110. Hookwell
    // records exactly what it was handed rather than pretending otherwise.
    const headers = new Headers();
    headers.append("x-trace", "one");
    headers.append("x-trace", "two");

    const response = await send({ headers, body: "{}" });
    const { id }: { id: string } = await response.json();

    expect(new Map(getRequest(id)!.headers).get("x-trace")).toBe("one, two");
  });

  it("keeps repeated set-cookie values separate", async () => {
    const headers = new Headers();
    headers.append("set-cookie", "a=1");
    headers.append("set-cookie", "b=2");

    const response = await send({ headers, body: "{}" });
    const { id }: { id: string } = await response.json();

    const cookies = getRequest(id)!.headers.filter(([name]) => name === "set-cookie");
    expect(cookies.map(([, value]) => value)).toEqual(["a=1", "b=2"]);
  });

  it("captures the query string separately from the path", async () => {
    const response = await send({ query: "?tenant=acme&retry=2", body: "{}" });
    const { id }: { id: string } = await response.json();
    const stored = getRequest(id)!;

    expect(stored.query).toBe("tenant=acme&retry=2");
    expect(stored.path).not.toContain("?");
  });

  it("records the source IP from proxy headers", async () => {
    const response = await send({
      headers: { "x-forwarded-for": "203.0.113.7, 10.0.0.1" },
      body: "{}",
    });
    const { id }: { id: string } = await response.json();
    expect(getRequest(id)?.ip).toBe("203.0.113.7");
  });

  it("accepts every HTTP method a sender might use", async () => {
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
      const request = new Request(captureUrl(endpoint.slug), { method });
      const response = await handleCapture(request, ctx({ slug: endpoint.slug }));
      expect(response.status, method).toBe(200);
    }

    const page = listRequests(endpoint.id, { limit: 50 });
    expect(page.requests.map((r) => r.method).sort()).toEqual(
      ["DELETE", "GET", "PATCH", "POST", "PUT"].sort(),
    );
  });

  it("answers HEAD with no body but still records the request", async () => {
    const request = new Request(captureUrl(endpoint.slug), { method: "HEAD" });
    const response = await handleCapture(request, ctx({ slug: endpoint.slug }));

    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(listRequests(endpoint.id, { limit: 10 }).requests[0]?.method).toBe("HEAD");
  });

  it("answers a CORS preflight so browser-based senders work", async () => {
    const request = new Request(captureUrl(endpoint.slug), { method: "OPTIONS" });
    const response = await handleCapture(request, ctx({ slug: endpoint.slug }));

    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("access-control-allow-methods")).toContain("POST");
  });

  it("allows any origin on capture responses", async () => {
    const response = await send({ body: "{}" });
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("captures a request with no body at all", async () => {
    const request = new Request(captureUrl(endpoint.slug), { method: "GET" });
    const response = await handleCapture(request, ctx({ slug: endpoint.slug }));
    const { id }: { id: string } = await response.json();

    const stored = getRequest(id)!;
    expect(stored.body).toBe("");
    expect(stored.sizeBytes).toBe(0);
  });
});

describe("capture — body encoding", () => {
  it("stores binary payloads base64 so they round-trip byte-identically", async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00]);
    const response = await send({
      headers: { "content-type": "image/png" },
      body: bytes,
    });
    const { id }: { id: string } = await response.json();
    const stored = getRequest(id)!;

    expect(stored.bodyEncoding).toBe("base64");
    expect([...Buffer.from(stored.body, "base64")]).toEqual([...bytes]);
  });

  it("falls back to base64 when a text content type carries invalid UTF-8", async () => {
    // A sender that lies about its content type must not corrupt the evidence.
    const response = await send({
      headers: { "content-type": "application/json" },
      body: new Uint8Array([0xff, 0xfe, 0xfd]),
    });
    const { id }: { id: string } = await response.json();
    const stored = getRequest(id)!;

    expect(stored.bodyEncoding).toBe("base64");
    expect([...Buffer.from(stored.body, "base64")]).toEqual([0xff, 0xfe, 0xfd]);
  });

  it("keeps multi-byte UTF-8 text intact", async () => {
    const text = JSON.stringify({ note: "日本語 · emoji 🎣 · naïve" });
    const response = await send({ headers: { "content-type": "application/json" }, body: text });
    const { id }: { id: string } = await response.json();

    expect(getRequest(id)?.body).toBe(text);
    expect(getRequest(id)?.bodyEncoding).toBe("utf8");
  });
});

describe("capture — limits and rejections", () => {
  it("returns 404 for an unknown capture URL and stores nothing", async () => {
    const request = new Request(captureUrl("no-such-endpoint-0000"), { method: "POST" });
    const response = await handleCapture(request, ctx({ slug: "no-such-endpoint-0000" }));

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({ error: "unknown_endpoint" });
  });

  it("rejects an oversized body with 413 but records that it arrived", async () => {
    const oversized = "x".repeat(1024 * 1024 + 64);
    const response = await send({
      headers: { "content-type": "text/plain" },
      body: oversized,
    });

    expect(response.status).toBe(413);
    const body: { ok: boolean; id: string; error: string } = await response.json();
    expect(body.error).toBe("body_too_large");

    const stored = getRequest(body.id)!;
    expect(stored.bodyTruncated).toBe(true);
    expect(stored.body).toBe("");
    expect(stored.sizeBytes).toBeGreaterThan(1024 * 1024);
  });

  it("stops reading a stream that exceeds the limit without a content-length", async () => {
    // A chunked sender cannot force unbounded memory use by omitting the header.
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 40; i += 1) {
          controller.enqueue(new Uint8Array(64 * 1024).fill(97));
        }
        controller.close();
      },
    });

    const request = new Request(captureUrl(endpoint.slug), {
      method: "POST",
      body: stream,
      headers: { "content-type": "text/plain" },
      // @ts-expect-error duplex is required by undici for streaming bodies
      duplex: "half",
    });
    const response = await handleCapture(request, ctx({ slug: endpoint.slug }));

    expect(response.status).toBe(413);
    const { id }: { id: string } = await response.json();
    expect(getRequest(id)?.bodyTruncated).toBe(true);
  });

  it("rate limits a flood and does not store the excess", async () => {
    process.env.CAPTURE_RATE_LIMIT = "120";
    let limited = 0;

    for (let i = 0; i < 125; i += 1) {
      const response = await send({ body: "{}" });
      if (response.status === 429) limited += 1;
    }

    expect(limited).toBe(5);
    expect(listRequests(endpoint.id, { limit: 200 }).requests).toHaveLength(120);
  });

  it("tells a rate-limited sender when to retry", async () => {
    for (let i = 0; i < 120; i += 1) await send({ body: "{}" });
    const response = await send({ body: "{}" });

    expect(response.status).toBe(429);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("limits each endpoint independently", async () => {
    const other = createEndpoint(PROJECT_ID, "second endpoint");
    for (let i = 0; i < 120; i += 1) await send({ body: "{}" });

    expect((await send({ body: "{}" })).status).toBe(429);

    const request = new Request(captureUrl(other.slug), { method: "POST" });
    const response = await handleCapture(request, ctx({ slug: other.slug }));
    expect(response.status).toBe(200);
  });
});

describe("capture — sub-paths", () => {
  it("records the sub-path a sender appended", async () => {
    const request = new Request(`http://localhost:3000/h/${endpoint.slug}/orders/created`, {
      method: "POST",
      body: "{}",
    });
    const response = await handleCapture(
      request,
      ctx({ slug: endpoint.slug, rest: ["orders", "created"] }),
    );

    const { id }: { id: string } = await response.json();
    expect(getRequest(id)?.path).toBe(`/h/${endpoint.slug}/orders/created`);
  });

  it("encodes path segments so a crafted segment cannot alter the stored path", async () => {
    const request = new Request(`http://localhost:3000/h/${endpoint.slug}/a`, { method: "POST" });
    const response = await handleCapture(
      request,
      ctx({ slug: endpoint.slug, rest: ["a b", "c?d"] }),
    );

    const { id }: { id: string } = await response.json();
    const path = getRequest(id)!.path;
    expect(path).toBe(`/h/${endpoint.slug}/a%20b/c%3Fd`);
    expect(path).not.toContain("?");
  });
});
