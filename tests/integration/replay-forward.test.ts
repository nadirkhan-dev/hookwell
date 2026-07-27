import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as replayRoute } from "@/app/api/requests/[id]/replay/route";
import { handleCapture } from "@/app/h/[slug]/route";
import { waitForBackgroundTasks } from "@/lib/background";
import { captureLimiter } from "@/lib/ratelimit";
import { createEndpoint, getRequestSummary, updateEndpoint } from "@/lib/repo";
import { captureUrl, ctx, startSink, type Sink, seedTenant } from "../helpers";
import type { Endpoint } from "@/lib/types";

/**
 * Delivery is tested against real `node:http` servers on ephemeral ports —
 * no mocked fetch — so timeouts, redirects, and header handling are exercised
 * as they behave in production.
 */

let endpoint: Endpoint;
const { project } = seedTenant();
const PROJECT_ID = project.id;
const sinks: Sink[] = [];

beforeEach(() => {
  endpoint = createEndpoint(PROJECT_ID, "delivery tests");
  captureLimiter().reset();
});

afterEach(async () => {
  await Promise.all(sinks.splice(0).map((sink) => sink.close()));
});

async function sink(...args: Parameters<typeof startSink>): Promise<Sink> {
  const created = await startSink(...args);
  sinks.push(created);
  return created;
}

async function capture(init: RequestInit = {}): Promise<string> {
  const response = await handleCapture(
    new Request(captureUrl(endpoint.slug), { method: "POST", ...init }),
    ctx({ slug: endpoint.slug }),
  );
  const body: { id: string } = await response.json();
  return body.id;
}

async function replay(id: string, targetUrl: string) {
  return replayRoute(
    new NextRequest(`http://localhost:3000/api/requests/${id}/replay`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ targetUrl }),
    }),
    ctx({ id }),
  );
}

describe("replay", () => {
  it("sends the stored method, headers, and body to the target", async () => {
    const target = await sink();
    const id = await capture({
      headers: { "content-type": "application/json", "x-stripe-signature": "t=1,v1=abc" },
      body: '{"event":"invoice.paid"}',
    });

    const response = await replay(id, `${target.url}/webhooks`);
    expect(response.status).toBe(200);

    const result: { ok: boolean; status: number; durationMs: number } = await response.json();
    expect(result.ok).toBe(true);
    expect(result.status).toBe(200);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);

    const received = target.received[0]!;
    expect(received.method).toBe("POST");
    expect(received.url).toBe("/webhooks");
    expect(received.body.toString()).toBe('{"event":"invoice.paid"}');
    expect(received.headers["x-stripe-signature"]).toBe("t=1,v1=abc");
    expect(received.headers["x-hookwell-replay"]).toBe("1");
  });

  it("delivers binary payloads byte-for-byte", async () => {
    const target = await sink();
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00, 0xfe]);
    const id = await capture({ headers: { "content-type": "image/png" }, body: bytes });

    await replay(id, `${target.url}/binary`);
    expect([...target.received[0]!.body]).toEqual([...bytes]);
  });

  it("recomputes content-length instead of replaying a stale one", async () => {
    const target = await sink();
    const id = await capture({
      headers: { "content-type": "application/json", "content-length": "99999" },
      body: '{"a":1}',
    });

    await replay(id, target.url);
    expect(target.received[0]!.headers["content-length"]).toBe("7");
  });

  it("does not forward the original Host header", async () => {
    const target = await sink();
    const id = await capture({ headers: { host: "original.example" }, body: "{}" });

    await replay(id, target.url);
    expect(target.received[0]!.headers.host).not.toBe("original.example");
  });

  it("reports a non-2xx answer as a completed replay", async () => {
    const target = await sink((_request, response) => {
      response.writeHead(422, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "unprocessable" }));
    });
    const id = await capture({ body: "{}" });

    const result: { ok: boolean; status: number } = await (await replay(id, target.url)).json();
    expect(result.ok).toBe(true);
    expect(result.status).toBe(422);
  });

  it("reports an unreachable target without failing the API call", async () => {
    const closed = await startSink();
    const url = closed.url;
    await closed.close();

    const id = await capture({ body: "{}" });
    const response = await replay(id, url);

    expect(response.status).toBe(200);
    const result: { ok: boolean; error: string } = await response.json();
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it("follows a redirect to another allowed target", async () => {
    const finalTarget = await sink();
    const redirector = await sink((_request, response) => {
      response.writeHead(307, { location: `${finalTarget.url}/moved` });
      response.end();
    });

    const id = await capture({ body: '{"n":1}' });
    const result: { ok: boolean; status: number } = await (await replay(id, redirector.url)).json();

    expect(result.ok).toBe(true);
    expect(result.status).toBe(200);
    expect(finalTarget.received[0]!.url).toBe("/moved");
  });

  it("stops after too many redirects instead of looping", async () => {
    const looper = await sink((request, response) => {
      response.writeHead(302, { location: `${looper.url}${request.url}/again` });
      response.end();
    });

    const id = await capture({ body: "{}" });
    const result: { ok: boolean; error: string } = await (await replay(id, looper.url)).json();

    expect(result.ok).toBe(false);
    expect(result.error).toContain("redirects");
  });

  it("rejects a target that is not an absolute http(s) URL", async () => {
    const id = await capture({ body: "{}" });

    for (const targetUrl of ["file:///etc/passwd", "/relative", "not a url", ""]) {
      const response = await replay(id, targetUrl);
      expect(response.status, targetUrl).toBe(400);
    }
  });

  it("returns 404 when replaying a request that no longer exists", async () => {
    const target = await sink();
    const response = await replay("rq_missing", target.url);
    expect(response.status).toBe(404);
  });
});

describe("automatic forwarding", () => {
  it("delivers a captured request and records the outcome", async () => {
    const target = await sink();
    updateEndpoint(endpoint.id, { forwardUrl: `${target.url}/inbound` });

    const id = await capture({
      headers: { "content-type": "application/json" },
      body: '{"event":"order.created"}',
    });
    await waitForBackgroundTasks();

    expect(target.received).toHaveLength(1);
    expect(target.received[0]!.body.toString()).toBe('{"event":"order.created"}');
    expect(target.received[0]!.headers["x-hookwell-forwarded"]).toBe("1");

    const summary = getRequestSummary(id)!;
    expect(summary.forwardStatus).toBe(200);
    expect(summary.forwardError).toBeNull();
    expect(summary.forwardDurationMs).toBeGreaterThanOrEqual(0);
  });

  it("acknowledges the sender before the target has answered", async () => {
    // A slow downstream service must never delay the capture ACK, or senders
    // will time out and retry (docs/DECISIONS.md D8).
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });

    const target = await sink((_request, response) => {
      void held.then(() => {
        response.writeHead(200);
        response.end();
      });
    });
    updateEndpoint(endpoint.id, { forwardUrl: target.url });

    const started = Date.now();
    const id = await capture({ body: "{}" });
    const ackMs = Date.now() - started;

    expect(ackMs).toBeLessThan(1000);
    expect(getRequestSummary(id)!.forwardStatus).toBeNull();

    release();
    await waitForBackgroundTasks();
    expect(getRequestSummary(id)!.forwardStatus).toBe(200);
  });

  it("records a failed delivery without losing the captured request", async () => {
    const closed = await startSink();
    const url = closed.url;
    await closed.close();
    updateEndpoint(endpoint.id, { forwardUrl: url });

    const id = await capture({ body: '{"kept":true}' });
    await waitForBackgroundTasks();

    const summary = getRequestSummary(id)!;
    expect(summary.forwardStatus).toBeNull();
    expect(summary.forwardError).toBeTruthy();
    // The evidence survives even though delivery failed.
    expect(summary.id).toBe(id);
  });

  it("records the status when the target rejects the delivery", async () => {
    const target = await sink((_request, response) => {
      response.writeHead(500);
      response.end();
    });
    updateEndpoint(endpoint.id, { forwardUrl: target.url });

    const id = await capture({ body: "{}" });
    await waitForBackgroundTasks();

    expect(getRequestSummary(id)!.forwardStatus).toBe(500);
  });

  it("does not forward when no forward URL is configured", async () => {
    const target = await sink();
    await capture({ body: "{}" });
    await waitForBackgroundTasks();
    expect(target.received).toHaveLength(0);
  });

  it("does not forward a request whose body was dropped for being too large", async () => {
    const target = await sink();
    updateEndpoint(endpoint.id, { forwardUrl: target.url });

    await capture({ headers: { "content-type": "text/plain" }, body: "x".repeat(1024 * 1024 + 8) });
    await waitForBackgroundTasks();

    expect(target.received).toHaveLength(0);
  });

  it("stops a forwarding loop at the hop limit", async () => {
    const target = await sink();
    updateEndpoint(endpoint.id, { forwardUrl: target.url });

    // A request that already carries the maximum hop count is captured but not
    // relayed, so two Hookwell instances pointed at each other cannot spin.
    await capture({ headers: { "x-hookwell-hops": "3" }, body: "{}" });
    await waitForBackgroundTasks();
    expect(target.received).toHaveLength(0);

    await capture({ headers: { "x-hookwell-hops": "1" }, body: "{}" });
    await waitForBackgroundTasks();
    expect(target.received).toHaveLength(1);
    expect(target.received[0]!.headers["x-hookwell-hops"]).toBe("2");
  });

  it("increments the hop counter on every relay", async () => {
    const target = await sink();
    updateEndpoint(endpoint.id, { forwardUrl: target.url });

    await capture({ body: "{}" });
    await waitForBackgroundTasks();
    expect(target.received[0]!.headers["x-hookwell-hops"]).toBe("1");
  });
});
