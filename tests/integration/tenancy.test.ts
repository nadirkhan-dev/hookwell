import { NextRequest } from "next/server";
import { beforeAll, describe, expect, it } from "vitest";
import { GET as listEndpointsRoute, POST as createEndpointRoute } from "@/app/api/endpoints/route";
import { GET as analyticsRoute } from "@/app/api/analytics/route";
import { POST as createKeyRoute } from "@/app/api/keys/route";
import { DELETE as deleteProjectRoute } from "@/app/api/projects/[projectId]/route";
import { PATCH as changeRoleRoute } from "@/app/api/organizations/[orgId]/members/[userId]/route";
import { createApiKey, narrowScopesToRole } from "@/lib/apikeys";
import { createEndpoint, listEndpoints } from "@/lib/repo";
import { changeMemberRole } from "@/lib/tenancy";
import { authHeaders, ctx, keyHeaders, seedMember, seedTenant } from "../helpers";

/**
 * The two properties this whole release rests on: one tenant can never see or
 * touch another's data, and a role can never exceed its permissions.
 */

const alpha = seedTenant({ name: "Alpha" });
const beta = seedTenant({ name: "Beta" });

let alphaAuth: Record<string, string>;

beforeAll(async () => {
  alphaAuth = await authHeaders(alpha.user.id);
});

function req(
  url: string,
  headers: Record<string, string>,
  init: { method?: string } = {},
): NextRequest {
  return new NextRequest(url, { headers, method: init.method ?? "GET" });
}

function jsonReq(
  url: string,
  headers: Record<string, string>,
  method: string,
  body: unknown,
): NextRequest {
  return new NextRequest(url, { method, headers, body: JSON.stringify(body) });
}

describe("tenant isolation", () => {
  it("does not show one organisation's endpoints to another", async () => {
    createEndpoint(alpha.project.id, "alpha secret endpoint");
    createEndpoint(beta.project.id, "beta secret endpoint");

    const response = await listEndpointsRoute(
      req(`http://localhost:3000/api/endpoints?projectId=${alpha.project.id}`, alphaAuth),
    );
    const { endpoints }: { endpoints: Array<{ name: string }> } = await response.json();

    expect(endpoints.map((endpoint) => endpoint.name)).toContain("alpha secret endpoint");
    expect(endpoints.map((endpoint) => endpoint.name)).not.toContain("beta secret endpoint");
  });

  it("returns 404, not 403, when reaching into another tenant's project", async () => {
    // A 403 would confirm the id is real, which the caller has not earned.
    const response = await listEndpointsRoute(
      req(`http://localhost:3000/api/endpoints?projectId=${beta.project.id}`, alphaAuth),
    );

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({ error: "project_not_found" });
  });

  it("refuses to create an endpoint inside someone else's project", async () => {
    const response = await createEndpointRoute(
      jsonReq("http://localhost:3000/api/endpoints", alphaAuth, "POST", {
        name: "trespassing",
        projectId: beta.project.id,
      }),
    );

    expect(response.status).toBe(404);
    expect(listEndpoints(beta.project.id).some((e) => e.name === "trespassing")).toBe(false);
  });

  it("refuses to delete another tenant's project", async () => {
    const response = await deleteProjectRoute(
      req(`http://localhost:3000/api/projects/${beta.project.id}`, alphaAuth, { method: "DELETE" }),
      ctx({ projectId: beta.project.id }),
    );

    expect(response.status).toBe(404);
  });

  it("does not leak another tenant's analytics", async () => {
    const response = await analyticsRoute(
      req(`http://localhost:3000/api/analytics?projectId=${beta.project.id}`, alphaAuth),
    );
    expect(response.status).toBe(404);
  });

  it("rejects an unauthenticated request outright", async () => {
    const response = await listEndpointsRoute(
      req(`http://localhost:3000/api/endpoints?projectId=${alpha.project.id}`, {}),
    );
    expect(response.status).toBe(401);
  });
});

describe("role enforcement", () => {
  it("lets a viewer read but not write", async () => {
    const viewer = seedMember(alpha.org.id, "viewer");
    const headers = await authHeaders(viewer.id);

    const read = await listEndpointsRoute(
      req(`http://localhost:3000/api/endpoints?projectId=${alpha.project.id}`, headers),
    );
    expect(read.status).toBe(200);

    const write = await createEndpointRoute(
      jsonReq("http://localhost:3000/api/endpoints", headers, "POST", {
        name: "viewer should not manage this",
        projectId: alpha.project.id,
      }),
    );
    expect(write.status).toBe(403);
    await expect(write.json()).resolves.toMatchObject({ error: "forbidden" });
  });

  it("lets a developer create endpoints but not delete the project", async () => {
    const developer = seedMember(alpha.org.id, "developer");
    const headers = await authHeaders(developer.id);

    const created = await createEndpointRoute(
      jsonReq("http://localhost:3000/api/endpoints", headers, "POST", {
        name: "developer endpoint",
        projectId: alpha.project.id,
      }),
    );
    expect(created.status).toBe(201);

    const deleted = await deleteProjectRoute(
      req(`http://localhost:3000/api/projects/${alpha.project.id}`, headers, { method: "DELETE" }),
      ctx({ projectId: alpha.project.id }),
    );
    expect(deleted.status).toBe(403);
  });

  it("stops an admin from promoting anyone to owner", async () => {
    const admin = seedMember(alpha.org.id, "admin");
    const target = seedMember(alpha.org.id, "developer");
    const headers = await authHeaders(admin.id);

    const response = await changeRoleRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/${alpha.org.id}/members/${target.id}`,
        headers,
        "PATCH",
        { role: "owner" },
      ),
      ctx({ orgId: alpha.org.id, userId: target.id }),
    );

    expect(response.status).toBe(403);
  });

  it("lets an admin change a non-owner role", async () => {
    const admin = seedMember(alpha.org.id, "admin");
    const target = seedMember(alpha.org.id, "viewer");
    const headers = await authHeaders(admin.id);

    const response = await changeRoleRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/${alpha.org.id}/members/${target.id}`,
        headers,
        "PATCH",
        { role: "developer" },
      ),
      ctx({ orgId: alpha.org.id, userId: target.id }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ membership: { role: "developer" } });
  });

  it("refuses to remove the last owner, leaving the org unadministrable", () => {
    const solo = seedTenant({ name: "Solo" });
    expect(() => changeMemberRole(solo.org.id, solo.user.id, "viewer")).toThrow(/last_owner/);
  });

  it("allows demoting an owner once another one exists", () => {
    const shared = seedTenant({ name: "Shared" });
    const second = seedMember(shared.org.id, "owner");

    expect(() => changeMemberRole(shared.org.id, shared.user.id, "admin")).not.toThrow();
    expect(() => changeMemberRole(shared.org.id, second.id, "admin")).toThrow(/last_owner/);
  });
});

describe("API keys as a principal", () => {
  it("authenticates a request and honours its scopes", async () => {
    const { plaintext } = createApiKey({
      orgId: alpha.org.id,
      projectId: alpha.project.id,
      name: "read only",
      scopes: ["endpoints:read"],
      createdBy: alpha.user.id,
    });

    const read = await listEndpointsRoute(
      req(
        `http://localhost:3000/api/endpoints?projectId=${alpha.project.id}`,
        keyHeaders(plaintext),
      ),
    );
    expect(read.status).toBe(200);

    // The same key must not be able to write.
    const write = await createEndpointRoute(
      jsonReq("http://localhost:3000/api/endpoints", keyHeaders(plaintext), "POST", {
        name: "should be refused",
        projectId: alpha.project.id,
      }),
    );
    expect(write.status).toBe(403);
    await expect(write.json()).resolves.toMatchObject({ error: "scope_insufficient" });
  });

  it("confines a project-scoped key to that project", async () => {
    const second = createEndpoint(alpha.project.id, "for scoping");
    expect(second.projectId).toBe(alpha.project.id);

    const otherProject = seedTenant({ name: "Third" });
    const { plaintext } = createApiKey({
      orgId: alpha.org.id,
      projectId: alpha.project.id,
      name: "scoped",
      scopes: ["endpoints:read"],
      createdBy: alpha.user.id,
    });

    const response = await listEndpointsRoute(
      req(
        `http://localhost:3000/api/endpoints?projectId=${otherProject.project.id}`,
        keyHeaders(plaintext),
      ),
    );
    expect(response.status).toBe(404);
  });

  it("rejects unknown, malformed, and revoked keys alike", async () => {
    const { plaintext } = createApiKey({
      orgId: alpha.org.id,
      projectId: alpha.project.id,
      name: "to be revoked",
      scopes: ["endpoints:read"],
      createdBy: alpha.user.id,
    });

    const { revokeApiKey, verifyApiKey } = await import("@/lib/apikeys");
    expect(verifyApiKey(plaintext)).not.toBeNull();

    revokeApiKey(verifyApiKey(plaintext)!.apiKey.id);
    expect(verifyApiKey(plaintext)).toBeNull();

    for (const bad of ["hw_live_nope_nope", "garbage", ""]) {
      expect(verifyApiKey(bad), bad).toBeNull();
    }
  });

  it("rejects an expired key", async () => {
    const { verifyApiKey } = await import("@/lib/apikeys");
    const { plaintext } = createApiKey({
      orgId: alpha.org.id,
      projectId: alpha.project.id,
      name: "already expired",
      scopes: ["endpoints:read"],
      createdBy: alpha.user.id,
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });

    expect(verifyApiKey(plaintext)).toBeNull();
  });

  it("keeps the old key alive through a rotation grace period", async () => {
    const { rotateApiKey, verifyApiKey } = await import("@/lib/apikeys");
    const { plaintext, apiKey } = createApiKey({
      orgId: alpha.org.id,
      projectId: alpha.project.id,
      name: "rotating",
      scopes: ["endpoints:read"],
      createdBy: alpha.user.id,
    });

    const rotated = rotateApiKey(apiKey.id, 24)!;

    // Rotation must not be an outage: both keys work during the grace period.
    expect(verifyApiKey(plaintext)).not.toBeNull();
    expect(verifyApiKey(rotated.plaintext)).not.toBeNull();
    expect(rotated.apiKey.rotatedFrom).toBe(apiKey.id);
    expect(rotated.apiKey.scopes).toEqual(apiKey.scopes);
  });

  it("cuts the old key off immediately when no grace is asked for", async () => {
    const { rotateApiKey, verifyApiKey } = await import("@/lib/apikeys");
    const { plaintext, apiKey } = createApiKey({
      orgId: alpha.org.id,
      projectId: alpha.project.id,
      name: "hard rotation",
      scopes: ["endpoints:read"],
      createdBy: alpha.user.id,
    });

    rotateApiKey(apiKey.id, 0);
    expect(verifyApiKey(plaintext)).toBeNull();
  });

  it("cannot be used to manage an organisation", async () => {
    const { plaintext } = createApiKey({
      orgId: alpha.org.id,
      projectId: null,
      name: "org-wide",
      scopes: ["endpoints:read", "endpoints:write"],
      createdBy: alpha.user.id,
    });

    const target = seedMember(alpha.org.id, "viewer");
    const response = await changeRoleRoute(
      jsonReq(
        `http://localhost:3000/api/organizations/${alpha.org.id}/members/${target.id}`,
        keyHeaders(plaintext),
        "PATCH",
        { role: "admin" },
      ),
      ctx({ orgId: alpha.org.id, userId: target.id }),
    );

    expect(response.status).toBe(403);
  });

  it("narrows requested scopes to the creator's role at the route", async () => {
    const developer = seedMember(alpha.org.id, "viewer");
    const headers = await authHeaders(developer.id);

    // A viewer cannot grant write scopes, so the request is refused outright.
    const response = await createKeyRoute(
      jsonReq("http://localhost:3000/api/keys", headers, "POST", {
        name: "over-reaching",
        scopes: ["endpoints:write"],
        projectId: alpha.project.id,
      }),
    );

    expect(response.status).toBe(403);
    expect(narrowScopesToRole(["endpoints:write"], "viewer")).toEqual([]);
  });

  it("returns the plaintext exactly once, at creation", async () => {
    const headers = await authHeaders(alpha.user.id);
    const response = await createKeyRoute(
      jsonReq("http://localhost:3000/api/keys", headers, "POST", {
        name: "shown once",
        scopes: ["endpoints:read", "analytics:read"],
        projectId: alpha.project.id,
      }),
    );

    expect(response.status).toBe(201);
    const body: { plaintext: string; key: { prefix: string }; granted: string[] } =
      await response.json();

    expect(body.plaintext.startsWith("hw_live_")).toBe(true);
    expect(body.plaintext).toContain(body.key.prefix);
    expect(body.granted).toEqual(["endpoints:read", "analytics:read"]);

    // The stored record must not carry the secret.
    expect(JSON.stringify(body.key)).not.toContain(body.plaintext.split("_")[3]);
  });
});
