import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";
import { env } from "@/lib/env";
import type { Role } from "@/lib/rbac";
import { SESSION_COOKIE, createSessionValue, sessionSecretFrom } from "@/lib/session";
import {
  addMember,
  changeMemberRole,
  createOrganization,
  createProject,
  createUser,
} from "@/lib/tenancy";

/** A real HTTP server used as a replay/forward target in integration tests. */
export interface Sink {
  url: string;
  received: Array<{
    method: string;
    url: string;
    headers: NodeJS.Dict<string | string[]>;
    body: Buffer;
  }>;
  close: () => Promise<void>;
}

export async function startSink(
  handler?: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<Sink> {
  const received: Sink["received"] = [];

  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.push({
        method: request.method ?? "",
        url: request.url ?? "",
        headers: request.headers,
        body: Buffer.concat(chunks),
      });
      if (handler) handler(request, response);
      else {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ received: true }));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    received,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}

/**
 * Create a user, organisation, and project.
 *
 * Endpoints must belong to a project since 2.0, so almost every integration test
 * needs a tenant to hang its fixtures off.
 */
export function seedTenant(options: { role?: Role; name?: string } = {}) {
  const suffix = randomBytes(4).toString("hex");
  const user = createUser({
    email: `test-${suffix}@example.test`,
    name: options.name ?? "Test User",
    passwordHash: null,
  });
  const org = createOrganization(options.name ?? `Org ${suffix}`, user.id);
  const project = createProject(org.id, "Default");

  if (options.role && options.role !== "owner") {
    changeMemberRole(org.id, user.id, options.role);
  }

  return { user, org, project };
}

/** Add a second person to an existing organisation with a given role. */
export function seedMember(orgId: string, role: Role) {
  const suffix = randomBytes(4).toString("hex");
  const user = createUser({
    email: `member-${suffix}@example.test`,
    name: `Member ${role}`,
    passwordHash: null,
  });
  addMember(orgId, user.id, role);
  return user;
}

/**
 * A cookie header carrying a valid session for `userId`.
 *
 * Route handlers read credentials from the request they are given, so a test can
 * authenticate simply by attaching this — no request-scope shimming required.
 */
export async function sessionCookie(userId: string): Promise<string> {
  const secret = sessionSecretFrom(env.ADMIN_TOKEN, env.SESSION_SECRET);
  return `${SESSION_COOKIE}=${await createSessionValue(secret, userId)}`;
}

/** Headers that authenticate a request as `userId`. */
export async function authHeaders(userId: string): Promise<Record<string, string>> {
  return { cookie: await sessionCookie(userId), "content-type": "application/json" };
}

/** Headers that authenticate a request with an API key. */
export function keyHeaders(plaintextKey: string): Record<string, string> {
  return { authorization: `Bearer ${plaintextKey}`, "content-type": "application/json" };
}

/** Build the route-handler context object App Router passes as the 2nd argument. */
export function ctx<T extends Record<string, unknown>>(params: T): { params: Promise<T> } {
  return { params: Promise.resolve(params) };
}

export function captureUrl(slug: string, query = ""): string {
  return `http://localhost:3000/h/${slug}${query}`;
}
