import { NextRequest } from "next/server";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  DELETE as deleteEndpointRoute,
  GET as getEndpointRoute,
  PATCH,
} from "@/app/api/endpoints/[id]/route";
import { GET as listEndpointsRoute, POST as createEndpointRoute } from "@/app/api/endpoints/route";
import {
  DELETE as clearHistoryRoute,
  GET as listRequestsRoute,
} from "@/app/api/endpoints/[id]/requests/route";
import { handleCapture } from "@/app/h/[slug]/route";
import { captureLimiter } from "@/lib/ratelimit";
import { countRequests, createEndpoint } from "@/lib/repo";
import { authHeaders, captureUrl, ctx, seedTenant } from "../helpers";
import type { Endpoint } from "@/lib/types";

const { project, user } = seedTenant();
const PROJECT_ID = project.id;

let AUTH: Record<string, string>;

beforeAll(async () => {
  AUTH = await authHeaders(user.id);
});

function post(url: string, body: unknown): NextRequest {
  return new NextRequest(url, { method: "POST", headers: AUTH, body: JSON.stringify(body) });
}

function patch(url: string, body: unknown): NextRequest {
  return new NextRequest(url, { method: "PATCH", headers: AUTH, body: JSON.stringify(body) });
}

function get(url: string): NextRequest {
  return new NextRequest(url, { headers: AUTH });
}

function del(url: string): NextRequest {
  return new NextRequest(url, { method: "DELETE", headers: AUTH });
}

beforeEach(() => {
  captureLimiter().reset();
});

describe("endpoints — create and list", () => {
  it("creates an endpoint with a usable capture URL", async () => {
    const response = await createEndpointRoute(
      post("http://localhost:3000/api/endpoints", { name: "Stripe billing (dev)" }),
    );

    expect(response.status).toBe(201);
    const { endpoint }: { endpoint: Endpoint } = await response.json();
    expect(endpoint.name).toBe("Stripe billing (dev)");
    expect(endpoint.slug).toMatch(/^[a-z]+-[a-z]+-[0-9a-f]{4}$/);
    expect(endpoint.forwardUrl).toBeNull();
  });

  it("trims whitespace from the name", async () => {
    const response = await createEndpointRoute(
      post("http://localhost:3000/api/endpoints", { name: "  padded  " }),
    );
    const { endpoint }: { endpoint: Endpoint } = await response.json();
    expect(endpoint.name).toBe("padded");
  });

  it("rejects names that are empty or too long", async () => {
    for (const name of ["", "   ", "x".repeat(81)]) {
      const response = await createEndpointRoute(
        post("http://localhost:3000/api/endpoints", { name }),
      );
      expect(response.status, JSON.stringify(name)).toBe(400);
      await expect(response.json()).resolves.toMatchObject({ error: "invalid_request" });
    }
  });

  it("rejects a malformed JSON body with 400 rather than 500", async () => {
    const request = new NextRequest("http://localhost:3000/api/endpoints", {
      method: "POST",
      headers: AUTH,
      body: "{not json",
    });
    const response = await createEndpointRoute(request);
    expect(response.status).toBe(400);
  });

  it("allocates a unique slug for every endpoint", async () => {
    const slugs = new Set<string>();
    for (let i = 0; i < 25; i += 1) {
      const response = await createEndpointRoute(
        post("http://localhost:3000/api/endpoints", { name: `endpoint ${i}` }),
      );
      const { endpoint }: { endpoint: Endpoint } = await response.json();
      slugs.add(endpoint.slug);
    }
    expect(slugs.size).toBe(25);
  });

  it("lists endpoints with their traffic statistics", async () => {
    const endpoint = createEndpoint(PROJECT_ID, "stats target");
    await handleCapture(
      new Request(captureUrl(endpoint.slug), { method: "POST", body: "{}" }),
      ctx({ slug: endpoint.slug }),
    );

    const response = await listEndpointsRoute(get("http://localhost:3000/api/endpoints"));
    const {
      endpoints,
    }: { endpoints: Array<{ id: string; requestCount: number; lastReceivedAt: string | null }> } =
      await response.json();

    const found = endpoints.find((item) => item.id === endpoint.id);
    expect(found?.requestCount).toBe(1);
    expect(found?.lastReceivedAt).toBeTruthy();
  });
});

describe("endpoints — update", () => {
  it("renames an endpoint", async () => {
    const endpoint = createEndpoint(PROJECT_ID, "old name");
    const response = await PATCH(
      patch(`http://localhost:3000/api/endpoints/${endpoint.id}`, { name: "new name" }),
      ctx({ id: endpoint.id }),
    );

    expect(response.status).toBe(200);
    const { endpoint: updated }: { endpoint: Endpoint } = await response.json();
    expect(updated.name).toBe("new name");
    expect(updated.slug).toBe(endpoint.slug);
  });

  it("sets and clears the forward URL", async () => {
    const endpoint = createEndpoint(PROJECT_ID, "forwarder");

    const set = await PATCH(
      patch(`http://localhost:3000/api/endpoints/${endpoint.id}`, {
        forwardUrl: "http://127.0.0.1:9999/hook",
      }),
      ctx({ id: endpoint.id }),
    );
    const { endpoint: withForward }: { endpoint: Endpoint } = await set.json();
    expect(withForward.forwardUrl).toBe("http://127.0.0.1:9999/hook");

    const cleared = await PATCH(
      patch(`http://localhost:3000/api/endpoints/${endpoint.id}`, { forwardUrl: null }),
      ctx({ id: endpoint.id }),
    );
    const { endpoint: withoutForward }: { endpoint: Endpoint } = await cleared.json();
    expect(withoutForward.forwardUrl).toBeNull();
  });

  it("rejects a forward URL that is not absolute http(s)", async () => {
    const endpoint = createEndpoint(PROJECT_ID, "forwarder");
    for (const forwardUrl of [
      "not-a-url",
      "/relative/path",
      "ftp://host/f",
      "file:///etc/passwd",
    ]) {
      const response = await PATCH(
        patch(`http://localhost:3000/api/endpoints/${endpoint.id}`, { forwardUrl }),
        ctx({ id: endpoint.id }),
      );
      expect(response.status, forwardUrl).toBe(400);
    }
  });

  it("requires at least one field to change", async () => {
    const endpoint = createEndpoint(PROJECT_ID, "unchanged");
    const response = await PATCH(
      patch(`http://localhost:3000/api/endpoints/${endpoint.id}`, {}),
      ctx({ id: endpoint.id }),
    );
    expect(response.status).toBe(400);
  });

  it("returns 404 for an endpoint that does not exist", async () => {
    const response = await PATCH(
      patch("http://localhost:3000/api/endpoints/ep_missing", { name: "x" }),
      ctx({ id: "ep_missing" }),
    );
    expect(response.status).toBe(404);
  });
});

describe("endpoints — read and delete", () => {
  it("returns one endpoint with its stats", async () => {
    const endpoint = createEndpoint(PROJECT_ID, "readable");
    const response = await getEndpointRoute(
      get(`http://localhost:3000/api/endpoints/${endpoint.id}`),
      ctx({ id: endpoint.id }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      endpoint: { id: endpoint.id, requestCount: 0 },
    });
  });

  it("deletes an endpoint and everything it captured", async () => {
    const endpoint = createEndpoint(PROJECT_ID, "doomed");
    for (let i = 0; i < 3; i += 1) {
      await handleCapture(
        new Request(captureUrl(endpoint.slug), { method: "POST", body: "{}" }),
        ctx({ slug: endpoint.slug }),
      );
    }
    expect(countRequests(endpoint.id)).toBe(3);

    const response = await deleteEndpointRoute(
      del(`http://localhost:3000/api/endpoints/${endpoint.id}`),
      ctx({ id: endpoint.id }),
    );

    expect(response.status).toBe(204);
    expect(countRequests(endpoint.id)).toBe(0);

    // The capture URL stops working the moment the endpoint is gone.
    const capture = await handleCapture(
      new Request(captureUrl(endpoint.slug), { method: "POST" }),
      ctx({ slug: endpoint.slug }),
    );
    expect(capture.status).toBe(404);
  });

  it("returns 404 when deleting something that is already gone", async () => {
    const response = await deleteEndpointRoute(
      del("http://localhost:3000/api/endpoints/ep_missing"),
      ctx({ id: "ep_missing" }),
    );
    expect(response.status).toBe(404);
  });
});

describe("history — clearing", () => {
  it("clears captured requests but keeps the endpoint", async () => {
    const endpoint = createEndpoint(PROJECT_ID, "clearable");
    for (let i = 0; i < 5; i += 1) {
      await handleCapture(
        new Request(captureUrl(endpoint.slug), { method: "POST", body: "{}" }),
        ctx({ slug: endpoint.slug }),
      );
    }

    const response = await clearHistoryRoute(
      del(`http://localhost:3000/api/endpoints/${endpoint.id}/requests`),
      ctx({ id: endpoint.id }),
    );

    expect(response.status).toBe(204);
    expect(countRequests(endpoint.id)).toBe(0);

    // The endpoint still accepts traffic afterwards.
    const capture = await handleCapture(
      new Request(captureUrl(endpoint.slug), { method: "POST", body: "{}" }),
      ctx({ slug: endpoint.slug }),
    );
    expect(capture.status).toBe(200);
  });

  it("returns 404 when listing or clearing an unknown endpoint", async () => {
    const list = await listRequestsRoute(
      get("http://localhost:3000/api/endpoints/ep_missing/requests"),
      ctx({ id: "ep_missing" }),
    );
    expect(list.status).toBe(404);

    const clear = await clearHistoryRoute(
      del("http://localhost:3000/api/endpoints/ep_missing/requests"),
      ctx({ id: "ep_missing" }),
    );
    expect(clear.status).toBe(404);
  });
});
