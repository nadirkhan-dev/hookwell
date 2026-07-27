import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";
import { middleware } from "@/middleware";
import { POST as loginRoute } from "@/app/api/auth/login/route";
import { GET as healthRoute } from "@/app/api/health/route";
import { GET as streamRoute } from "@/app/api/endpoints/[id]/stream/route";
import { handleCapture } from "@/app/h/[slug]/route";
import { env } from "@/lib/env";
import { listenerCount } from "@/lib/events";
import { captureLimiter, loginLimiter } from "@/lib/ratelimit";
import { createEndpoint } from "@/lib/repo";
import { SESSION_COOKIE, createSessionValue, sessionSecretFrom } from "@/lib/session";
import { captureUrl, ctx, seedTenant } from "../helpers";

const SECRET = sessionSecretFrom(env.ADMIN_TOKEN, env.SESSION_SECRET);

const TEST_USER = "usr_middleware1";

async function validCookie(): Promise<string> {
  return `${SESSION_COOKIE}=${await createSessionValue(SECRET, TEST_USER)}`;
}

function request(path: string, cookie?: string): NextRequest {
  return new NextRequest(`http://localhost:3000${path}`, {
    headers: cookie ? { cookie } : {},
  });
}

const { project } = seedTenant();
const PROJECT_ID = project.id;

beforeEach(() => {
  loginLimiter().reset();
  captureLimiter().reset();
});

describe("middleware — default deny", () => {
  it("redirects an anonymous visitor to the sign-in page", async () => {
    const response = await middleware(request("/endpoints"));

    expect(response.status).toBe(307);
    const location = new URL(response.headers.get("location")!);
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("next")).toBe("/endpoints");
  });

  it("returns 401 rather than a redirect for API callers", async () => {
    for (const path of [
      "/api/endpoints",
      "/api/endpoints/ep_1",
      "/api/endpoints/ep_1/requests",
      "/api/endpoints/ep_1/stream",
      "/api/requests/rq_1",
      "/api/requests/rq_1/replay",
      "/api/requests/rq_1/curl",
      "/api/auth/logout",
      "/api/me",
      "/api/projects",
      "/api/analytics",
      "/api/keys",
      "/api/alerts",
      "/api/channels",
      "/api/organizations",
      "/api/security-events",
    ]) {
      const response = await middleware(request(path));
      expect(response.status, path).toBe(401);
      await expect(response.json(), path).resolves.toEqual({ error: "unauthorized" });
    }
  });

  it("lets a valid session through", async () => {
    const cookie = await validCookie();
    for (const path of ["/endpoints", "/api/endpoints", "/api/requests/rq_1"]) {
      const response = await middleware(request(path, cookie));
      expect(response.status, path).toBe(200);
    }
  });

  it("keeps the public surfaces open", async () => {
    for (const path of [
      "/login",
      "/signup",
      "/forgot-password",
      "/reset-password",
      "/api/auth/login",
      "/api/auth/signup",
      "/api/auth/forgot-password",
      "/api/auth/reset-password",
      "/api/health",
      "/h/amber-beacon-1a2b",
      "/h/amber-beacon-1a2b/orders/created",
    ]) {
      const response = await middleware(request(path));
      expect(response.status, path).toBe(200);
      expect(response.headers.get("location"), path).toBeNull();
    }
  });

  it("passes bearer credentials through to the Node layer", async () => {
    // Middleware cannot verify an API key on the Edge runtime, so it must not
    // reject one either — the route handler does the real check. Without this,
    // API keys are silently impossible to use.
    const withKey = new NextRequest("http://localhost:3000/api/endpoints", {
      headers: { authorization: "Bearer hw_live_0123456789_abcdefghij" },
    });
    expect((await middleware(withKey)).status).toBe(200);
  });

  it("still rejects a request with no credentials at all", async () => {
    const bare = new NextRequest("http://localhost:3000/api/endpoints");
    expect((await middleware(bare)).status).toBe(401);
  });

  it("rejects a forged or expired session", async () => {
    const forged = `${SESSION_COOKIE}=v2.${TEST_USER}.99999999999.notarealsignature`;
    expect((await middleware(request("/api/endpoints", forged))).status).toBe(401);

    const expired = `${SESSION_COOKIE}=${await createSessionValue(SECRET, TEST_USER, -60)}`;
    expect((await middleware(request("/api/endpoints", expired))).status).toBe(401);

    const wrongSecret = `${SESSION_COOKIE}=${await createSessionValue("some-other-secret", TEST_USER)}`;
    expect((await middleware(request("/api/endpoints", wrongSecret))).status).toBe(401);
  });

  it("does not put an absolute URL in the sign-in return path", async () => {
    // Guards against an open redirect: `next` is only ever a same-origin path.
    const response = await middleware(request("/endpoints/ep_123"));
    const next = new URL(response.headers.get("location")!).searchParams.get("next");
    expect(next).toBe("/endpoints/ep_123");
  });
});

describe("login", () => {
  function login(body: unknown, ip = "203.0.113.1"): Promise<Response> {
    return loginRoute(
      new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": ip },
        body: JSON.stringify(body),
      }),
    );
  }

  it("rejects a wrong token", async () => {
    const response = await login({ token: "not-the-token" });
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "invalid_credentials" });
  });

  it("gives the same answer for a wrong token as for a near-miss", async () => {
    const wrong = await login({ token: "x" });
    const nearMiss = await login({ token: env.ADMIN_TOKEN.slice(0, -1) });

    expect(nearMiss.status).toBe(wrong.status);
    await expect(nearMiss.json()).resolves.toEqual(await wrong.json());
  });

  it("requires a token field", async () => {
    expect((await login({})).status).toBe(400);
    expect((await login({ token: "" })).status).toBe(400);
  });

  it("rate limits repeated attempts from one source", async () => {
    let limited = 0;
    for (let i = 0; i < 12; i += 1) {
      const response = await login({ token: "wrong" }, "198.51.100.7");
      if (response.status === 429) limited += 1;
    }
    expect(limited).toBe(2);
  });

  it("limits each source address separately", async () => {
    for (let i = 0; i < 10; i += 1) await login({ token: "wrong" }, "198.51.100.8");
    expect((await login({ token: "wrong" }, "198.51.100.8")).status).toBe(429);
    expect((await login({ token: "wrong" }, "198.51.100.9")).status).toBe(401);
  });
});

describe("health", () => {
  it("reports readiness and touches the database", () => {
    const response = healthRoute();
    expect(response.status).toBe(200);
    return expect(response.json()).resolves.toMatchObject({ ok: true, schemaVersion: 2 });
  });
});

describe("live stream", () => {
  it("pushes newly captured requests to a subscriber", async () => {
    const endpoint = createEndpoint(PROJECT_ID, "stream tests");
    const controller = new AbortController();

    const response = await streamRoute(
      new NextRequest(`http://localhost:3000/api/endpoints/${endpoint.id}/stream`, {
        signal: controller.signal,
      }),
      ctx({ id: endpoint.id }),
    );

    expect(response.headers.get("content-type")).toContain("text/event-stream");

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();

    const ready = decoder.decode((await reader.read()).value);
    expect(ready).toContain("event: ready");

    await handleCapture(
      new Request(captureUrl(endpoint.slug), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"streamed":true}',
      }),
      ctx({ slug: endpoint.slug }),
    );

    const pushed = decoder.decode((await reader.read()).value);
    expect(pushed).toContain("event: request.new");

    const payload = JSON.parse(pushed.slice(pushed.indexOf("data: ") + 6).trim());
    expect(payload.method).toBe("POST");
    expect(payload.id).toMatch(/^rq_/);

    await reader.cancel();
    controller.abort();
  });

  it("only sends events for the endpoint being watched", async () => {
    const watched = createEndpoint(PROJECT_ID, "watched");
    const other = createEndpoint(PROJECT_ID, "other");
    const controller = new AbortController();

    const response = await streamRoute(
      new NextRequest(`http://localhost:3000/api/endpoints/${watched.id}/stream`, {
        signal: controller.signal,
      }),
      ctx({ id: watched.id }),
    );

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    await reader.read(); // ready

    await handleCapture(
      new Request(captureUrl(other.slug), { method: "POST", body: "{}" }),
      ctx({ slug: other.slug }),
    );
    await handleCapture(
      new Request(captureUrl(watched.slug), { method: "PUT", body: "{}" }),
      ctx({ slug: watched.slug }),
    );

    const chunk = decoder.decode((await reader.read()).value);
    const payload = JSON.parse(chunk.slice(chunk.indexOf("data: ") + 6).trim());
    // The first event received is the watched endpoint's, not the other one's.
    expect(payload.method).toBe("PUT");

    await reader.cancel();
    controller.abort();
  });

  it("releases its subscription when the client disconnects", async () => {
    const endpoint = createEndpoint(PROJECT_ID, "cleanup");
    const before = listenerCount();
    const controller = new AbortController();

    const response = await streamRoute(
      new NextRequest(`http://localhost:3000/api/endpoints/${endpoint.id}/stream`, {
        signal: controller.signal,
      }),
      ctx({ id: endpoint.id }),
    );

    const reader = response.body!.getReader();
    await reader.read();
    expect(listenerCount()).toBe(before + 1);

    controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(listenerCount()).toBe(before);
    await reader.cancel().catch(() => undefined);
  });

  it("returns 404 for an endpoint that does not exist", async () => {
    const response = await streamRoute(
      new NextRequest("http://localhost:3000/api/endpoints/ep_missing/stream"),
      ctx({ id: "ep_missing" }),
    );
    expect(response.status).toBe(404);
  });
});
