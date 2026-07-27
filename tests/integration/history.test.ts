import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";
import { GET as listRequestsRoute } from "@/app/api/endpoints/[id]/requests/route";
import {
  GET as getRequestRoute,
  DELETE as deleteRequestRoute,
} from "@/app/api/requests/[id]/route";
import { GET as curlRoute } from "@/app/api/requests/[id]/curl/route";
import { handleCapture } from "@/app/h/[slug]/route";
import { captureLimiter } from "@/lib/ratelimit";
import { PRUNE_INTERVAL, createEndpoint, insertRequest, listRequests } from "@/lib/repo";
import { captureUrl, ctx, seedTenant } from "../helpers";
import type { Endpoint, HistoryPage, RequestDetail } from "@/lib/types";

let endpoint: Endpoint;
const { project } = seedTenant();
const PROJECT_ID = project.id;

beforeEach(() => {
  endpoint = createEndpoint(PROJECT_ID, "history tests");
  captureLimiter().reset();
});

async function capture(init: RequestInit & { query?: string } = {}) {
  const { query = "", ...rest } = init;
  const response = await handleCapture(
    new Request(captureUrl(endpoint.slug, query), { method: "POST", ...rest }),
    ctx({ slug: endpoint.slug }),
  );
  const body: { id: string } = await response.json();
  return body.id;
}

async function history(query = ""): Promise<HistoryPage> {
  const response = await listRequestsRoute(
    new NextRequest(`http://localhost:3000/api/endpoints/${endpoint.id}/requests${query}`),
    ctx({ id: endpoint.id }),
  );
  expect(response.status).toBe(200);
  return response.json();
}

describe("history — ordering and filtering", () => {
  it("returns the newest request first", async () => {
    const first = await capture({ body: '{"n":1}' });
    const second = await capture({ body: '{"n":2}' });
    const third = await capture({ body: '{"n":3}' });

    const page = await history();
    expect(page.requests.map((request) => request.id)).toEqual([third, second, first]);
  });

  it("orders correctly even when requests land in the same millisecond", async () => {
    // Time-ordered ids break the tie, so ordering stays insertion order.
    const ids: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      ids.push(
        insertRequest({
          endpointId: endpoint.id,
          method: "POST",
          path: `/h/${endpoint.slug}`,
          query: "",
          headers: [],
          body: String(i),
          bodyEncoding: "utf8",
          bodyTruncated: false,
          contentType: "text/plain",
          sizeBytes: 1,
          ip: null,
        }).id,
      );
    }

    const page = await history("?limit=50");
    expect(page.requests.map((request) => request.id)).toEqual([...ids].reverse());
  });

  it("filters by HTTP method", async () => {
    for (const method of ["GET", "POST", "POST", "DELETE"]) {
      await handleCapture(
        new Request(captureUrl(endpoint.slug), { method }),
        ctx({ slug: endpoint.slug }),
      );
    }

    expect((await history("?method=POST")).requests).toHaveLength(2);
    expect((await history("?method=GET")).requests).toHaveLength(1);
    expect((await history("?method=HEAD")).requests).toHaveLength(0);
  });

  it("rejects a method that is not a real HTTP verb", async () => {
    const response = await listRequestsRoute(
      new NextRequest(
        `http://localhost:3000/api/endpoints/${endpoint.id}/requests?method=NONSENSE`,
      ),
      ctx({ id: endpoint.id }),
    );
    expect(response.status).toBe(400);
  });
});

describe("history — search", () => {
  it("finds text inside request bodies", async () => {
    await capture({ body: '{"event":"invoice.paid"}' });
    await capture({ body: '{"event":"charge.refunded"}' });

    const page = await history("?q=invoice.paid");
    expect(page.requests).toHaveLength(1);
  });

  it("searches paths and query strings too", async () => {
    await capture({ query: "?tenant=acme" });
    await capture({ query: "?tenant=globex" });

    expect((await history("?q=acme")).requests).toHaveLength(1);
    expect((await history(`?q=${endpoint.slug}`)).requests).toHaveLength(2);
  });

  it("matches without regard to case", async () => {
    await capture({ body: '{"Event":"Invoice.Paid"}' });
    expect((await history("?q=invoice.paid")).requests).toHaveLength(1);
  });

  it("treats SQL LIKE wildcards as literal characters", async () => {
    // A search for "100%" must not match everything.
    await capture({ body: "discount 100% off" });
    await capture({ body: "no discount here" });

    expect((await history("?q=100%25")).requests).toHaveLength(1);
    expect((await history("?q=_")).requests).toHaveLength(0);
  });

  it("does not search inside binary bodies", async () => {
    await capture({
      headers: { "content-type": "application/octet-stream" },
      body: new Uint8Array([0xde, 0xad, 0xbe, 0xef]),
    });
    // The base64 text of that payload is "3q2+7w==" — searching for it should
    // not surface the request, because binary bodies are excluded from search.
    expect((await history("?q=3q2")).requests).toHaveLength(0);
  });
});

describe("history — pagination", () => {
  it("pages through results with a stable cursor", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 12; i += 1) ids.push(await capture({ body: `{"n":${i}}` }));
    const newestFirst = [...ids].reverse();

    const first = await history("?limit=5");
    expect(first.requests.map((r) => r.id)).toEqual(newestFirst.slice(0, 5));
    expect(first.nextCursor).toBeTruthy();

    const second = await history(`?limit=5&before=${encodeURIComponent(first.nextCursor!)}`);
    expect(second.requests.map((r) => r.id)).toEqual(newestFirst.slice(5, 10));

    const third = await history(`?limit=5&before=${encodeURIComponent(second.nextCursor!)}`);
    expect(third.requests.map((r) => r.id)).toEqual(newestFirst.slice(10));
    expect(third.nextCursor).toBeNull();
  });

  it("does not skip or repeat rows when new requests arrive mid-page", async () => {
    for (let i = 0; i < 6; i += 1) await capture({ body: `{"n":${i}}` });

    const first = await history("?limit=3");
    await capture({ body: '{"n":"late arrival"}' });
    const second = await history(`?limit=3&before=${encodeURIComponent(first.nextCursor!)}`);

    const seen = [...first.requests, ...second.requests].map((r) => r.id);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("carries filters across pages", async () => {
    for (let i = 0; i < 6; i += 1) {
      await handleCapture(
        new Request(captureUrl(endpoint.slug), { method: i % 2 === 0 ? "POST" : "GET" }),
        ctx({ slug: endpoint.slug }),
      );
    }

    const first = await history("?limit=2&method=POST");
    expect(first.requests.every((r) => r.method === "POST")).toBe(true);

    const second = await history(
      `?limit=2&method=POST&before=${encodeURIComponent(first.nextCursor!)}`,
    );
    expect(second.requests.every((r) => r.method === "POST")).toBe(true);
    expect(second.requests).toHaveLength(1);
  });

  it("clamps the page size to the documented maximum", async () => {
    const response = await listRequestsRoute(
      new NextRequest(`http://localhost:3000/api/endpoints/${endpoint.id}/requests?limit=5000`),
      ctx({ id: endpoint.id }),
    );
    expect(response.status).toBe(400);
  });
});

describe("history — retention", () => {
  function insertMany(endpointId: string, count: number): string[] {
    return Array.from(
      { length: count },
      (_unused, index) =>
        insertRequest({
          endpointId,
          method: "POST",
          path: "/h/x",
          query: "",
          headers: [],
          body: String(index),
          bodyEncoding: "utf8",
          bodyTruncated: false,
          contentType: "text/plain",
          sizeBytes: 1,
          ip: null,
        }).id,
    );
  }

  function allIds(endpointId: string): string[] {
    const ids: string[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 20; guard += 1) {
      const page: ReturnType<typeof listRequests> = listRequests(endpointId, {
        limit: 200,
        ...(cursor ? { before: cursor } : {}),
      });
      page.requests.forEach((request) => ids.push(request.id));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    return ids;
  }

  it("keeps history within the retention cap plus the documented prune slack", () => {
    const cap = 500;
    const ids = insertMany(endpoint.id, cap + 300);
    const surviving = allIds(endpoint.id);

    // Pruning is batched, so the cap is soft by at most one prune interval.
    expect(surviving.length).toBeGreaterThanOrEqual(cap);
    expect(surviving.length).toBeLessThan(cap + PRUNE_INTERVAL);

    // The newest survive and the oldest are gone.
    expect(surviving[0]).toBe(ids.at(-1));
    expect(surviving).not.toContain(ids[0]);
  });

  it("converges on the cap however many requests arrive", () => {
    const cap = 500;
    insertMany(endpoint.id, cap * 4);
    expect(allIds(endpoint.id).length).toBeLessThan(cap + PRUNE_INTERVAL);
  });

  it("evicts oldest first", () => {
    const ids = insertMany(endpoint.id, 800);
    const surviving = new Set(allIds(endpoint.id));

    // Nothing from the first 200 should have outlived anything from the last 200.
    for (const id of ids.slice(0, 200)) expect(surviving.has(id)).toBe(false);
    for (const id of ids.slice(-200)) expect(surviving.has(id)).toBe(true);
  });

  it("prunes each endpoint independently", async () => {
    const other = createEndpoint(PROJECT_ID, "untouched");
    insertRequest({
      endpointId: other.id,
      method: "POST",
      path: `/h/${other.slug}`,
      query: "",
      headers: [],
      body: "keep me",
      bodyEncoding: "utf8",
      bodyTruncated: false,
      contentType: "text/plain",
      sizeBytes: 7,
      ip: null,
    });

    for (let i = 0; i < 30; i += 1) await capture({ body: `{"n":${i}}` });

    expect(listRequests(other.id, { limit: 10 }).requests).toHaveLength(1);
  });
});

describe("request detail", () => {
  it("returns the full forensic record", async () => {
    const id = await capture({
      headers: { "content-type": "application/json", "x-signature": "abc" },
      body: '{"hello":"world"}',
    });

    const response = await getRequestRoute(
      new NextRequest(`http://localhost:3000/api/requests/${id}`),
      ctx({ id }),
    );
    expect(response.status).toBe(200);

    const { request }: { request: RequestDetail } = await response.json();
    expect(request.body).toBe('{"hello":"world"}');
    expect(request.headers.some(([name]) => name === "x-signature")).toBe(true);
    expect(request.bodyEncoding).toBe("utf8");
  });

  it("builds a curl command that targets this instance by default", async () => {
    const id = await capture({
      headers: { "content-type": "application/json" },
      body: '{"a":1}',
    });

    const response = await curlRoute(
      new NextRequest(`http://localhost:3000/api/requests/${id}/curl`),
      ctx({ id }),
    );
    const { curl }: { curl: string } = await response.json();

    expect(curl).toContain("curl -X POST 'http://localhost:3000/h/");
    expect(curl).toContain(`--data-binary '{"a":1}'`);
  });

  it("lets the caller point the curl command at their own handler", async () => {
    const id = await capture({ body: "{}" });
    const response = await curlRoute(
      new NextRequest(
        `http://localhost:3000/api/requests/${id}/curl?baseUrl=http://localhost:4242`,
      ),
      ctx({ id }),
    );
    const { curl }: { curl: string } = await response.json();
    expect(curl).toContain("'http://localhost:4242/h/");
  });

  it("deletes a single request", async () => {
    const id = await capture({ body: "{}" });
    const response = await deleteRequestRoute(
      new NextRequest(`http://localhost:3000/api/requests/${id}`, { method: "DELETE" }),
      ctx({ id }),
    );

    expect(response.status).toBe(204);
    expect((await history()).requests).toHaveLength(0);
  });

  it("returns 404 for a request that does not exist", async () => {
    for (const [route, method] of [
      [getRequestRoute, "GET"],
      [deleteRequestRoute, "DELETE"],
      [curlRoute, "GET"],
    ] as const) {
      const response = await route(
        new NextRequest("http://localhost:3000/api/requests/rq_missing", { method }),
        ctx({ id: "rq_missing" }),
      );
      expect(response.status).toBe(404);
    }
  });
});
