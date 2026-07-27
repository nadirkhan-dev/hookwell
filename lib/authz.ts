import { cookies, headers } from "next/headers";
import { readCookie } from "./session";
import {
  SCOPE_FOR_PERMISSION,
  getApiKey,
  touchApiKey,
  verifyApiKey,
  type ApiScope,
} from "./apikeys";
import { env, isProduction } from "./env";
import { log } from "./log";
import { can, type Permission, type Role } from "./rbac";
import {
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  createSessionValue,
  sessionSecretFrom,
  timingSafeEqualString,
  verifySessionValue,
} from "./session";
import { recordSecurityEvent } from "./security-events";
import {
  createOrganization,
  createProject,
  createUser,
  countUsers,
  getMembership,
  getUser,
  getUserByEmail,
  listOrganizationsForUser,
  recordLogin,
  resolveProjectAccess,
} from "./tenancy";
import { DomainError } from "./types";

/**
 * One authorisation path for three kinds of caller.
 *
 * A dashboard session, a legacy `ADMIN_TOKEN`, and an API key all resolve to the
 * same `AuthContext` before any handler runs, so permission checks never have to
 * ask how the caller arrived. That is what keeps a capability from being enforced
 * in the session path and forgotten in the API-key path.
 */

export type Principal = "session" | "legacy-token" | "api-key";

export interface AuthContext {
  principal: Principal;
  userId: string | null;
  /** Scopes are present only for API keys; a human session is unscoped. */
  scopes: ApiScope[] | null;
  apiKeyId: string | null;
}

export interface ProjectContext extends AuthContext {
  projectId: string;
  orgId: string;
  role: Role;
}

export function sessionSecret(): string {
  return sessionSecretFrom(env.ADMIN_TOKEN, env.SESSION_SECRET);
}

/* ── Sessions ──────────────────────────────────────────────────────────── */

export async function startSession(userId: string): Promise<void> {
  const store = await cookies();
  store.set(SESSION_COOKIE, await createSessionValue(sessionSecret(), userId), {
    httpOnly: true,
    sameSite: "lax",
    secure: isProduction,
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

export async function endSession(): Promise<void> {
  const store = await cookies();
  store.set(SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: isProduction,
    path: "/",
    maxAge: 0,
  });
}

/** Constant-time comparison against the legacy single-admin token. */
export function isValidAdminToken(candidate: string): boolean {
  return timingSafeEqualString(candidate, env.ADMIN_TOKEN);
}

/* ── Bootstrap (self-hosted compatibility) ─────────────────────────────── */

/**
 * The account that `ADMIN_TOKEN` signs in as.
 *
 * Migration 002 creates this when it adopts an existing 1.0 database. A fresh
 * install has no users at all, so the first legacy-token sign-in creates the
 * account, organisation, and project here instead — meaning a self-hosted
 * operator who has never heard of "teams" still gets a working dashboard.
 */
export function ensureBootstrapUser(): string {
  const email = env.BOOTSTRAP_EMAIL;
  const existing = getUserByEmail(email);
  if (existing) return existing.id;

  const user = createUser({
    email,
    name: "Administrator",
    passwordHash: null,
    isBootstrap: true,
  });

  const org = createOrganization("Default", user.id);
  createProject(org.id, "Default");

  log.info("bootstrap account created", { userId: user.id, email });
  return user.id;
}

/** True when nobody has signed up yet — used to offer first-run setup. */
export function needsFirstRunSetup(): boolean {
  return countUsers() === 0;
}

/* ── Resolving the caller ──────────────────────────────────────────────── */

/**
 * Read credentials from an explicit request when one is available, falling back
 * to Next's ambient request store for server components.
 *
 * Route handlers always have the request in hand, so they pass it: an explicit
 * dependency is easier to follow and — unlike the async-storage version — can be
 * exercised by a test that calls the handler directly.
 */
async function readCredentials(
  request?: Request,
): Promise<{ authorization: string | null; cookieValue: string | undefined }> {
  if (request) {
    return {
      authorization: request.headers.get("authorization"),
      cookieValue: readCookie(request.headers.get("cookie"), SESSION_COOKIE),
    };
  }

  const [headerList, store] = await Promise.all([headers(), cookies()]);
  return {
    authorization: headerList.get("authorization"),
    cookieValue: store.get(SESSION_COOKIE)?.value,
  };
}

/**
 * Identify the caller from the incoming request.
 *
 * Order matters: an explicit `Authorization` header is a deliberate machine call
 * and should win over any cookie the browser happened to attach.
 */
export async function resolveAuth(request?: Request): Promise<AuthContext | null> {
  const { authorization, cookieValue } = await readCredentials(request);

  if (authorization?.toLowerCase().startsWith("bearer ")) {
    const presented = authorization.slice(7).trim();
    const verified = verifyApiKey(presented);

    if (!verified) {
      recordSecurityEvent({
        type: "api_key.rejected",
        severity: "warning",
        detail: { reason: "unknown, revoked, or expired key" },
      });
      return null;
    }

    touchApiKey(verified.apiKey.id, verified.apiKey.lastUsedAt);
    return {
      principal: "api-key",
      userId: verified.apiKey.createdBy,
      scopes: verified.apiKey.scopes,
      apiKeyId: verified.apiKey.id,
    };
  }

  const { valid, userId, legacy } = await verifySessionValue(cookieValue, sessionSecret());
  if (!valid) return null;

  // A session issued by Hookwell 1.0 carries no user id; it belongs to the
  // bootstrap account by definition, so upgrading does not sign anyone out.
  const resolvedUserId = userId ?? (legacy ? ensureBootstrapUser() : null);
  if (!resolvedUserId) return null;

  // The Edge middleware can only check the signature; whether this user still
  // exists and is active is decided here, where the database is reachable.
  const user = getUser(resolvedUserId);
  if (!user || !user.isActive) return null;

  return { principal: "session", userId: user.id, scopes: null, apiKeyId: null };
}

export async function requireAuth(request?: Request): Promise<AuthContext> {
  const auth = await resolveAuth(request);
  if (!auth) throw new DomainError("unauthorized", 401);
  return auth;
}

export async function requireUser(
  request?: Request,
): Promise<{ auth: AuthContext; userId: string }> {
  const auth = await requireAuth(request);
  if (!auth.userId) throw new DomainError("unauthorized", 401);
  return { auth, userId: auth.userId };
}

/* ── Authorising an action on a project ────────────────────────────────── */

/**
 * Resolve the caller's access to a project and assert a permission.
 *
 * A caller who cannot see the project at all gets 404 rather than 403: a 403
 * would confirm that the identifier is real, which is information they have not
 * earned.
 */
export async function requireProjectPermission(
  projectId: string,
  permission: Permission,
  request?: Request,
): Promise<ProjectContext> {
  const auth = await requireAuth(request);

  if (!auth.userId) throw new DomainError("unauthorized", 401);

  const access = resolveProjectAccess(projectId, auth.userId);
  if (!access) throw new DomainError("project_not_found", 404);

  if (!can(access.role, permission)) {
    throw new DomainError("forbidden", 403, `Your role (${access.role}) cannot ${permission}.`);
  }

  // An API key is additionally bounded by its own scopes and by the project it
  // was issued for, so a leaked read key cannot be used to write.
  if (auth.principal === "api-key") {
    assertKeyScope(auth, permission);
    assertKeyProject(auth, projectId);
  }

  return {
    ...auth,
    projectId,
    orgId: access.project.orgId,
    role: access.role,
  };
}

function assertKeyScope(auth: AuthContext, permission: Permission): void {
  const required = SCOPE_FOR_PERMISSION[permission];
  if (!required) {
    // Organisation and member management are deliberately out of reach for keys.
    throw new DomainError("scope_insufficient", 403, "API keys cannot perform this action.");
  }
  if (!auth.scopes?.includes(required)) {
    throw new DomainError(
      "scope_insufficient",
      403,
      `This key is missing the "${required}" scope.`,
    );
  }
}

function assertKeyProject(auth: AuthContext, projectId: string): void {
  if (!auth.apiKeyId) return;
  const key = getApiKey(auth.apiKeyId);
  if (key?.projectId && key.projectId !== projectId) {
    throw new DomainError("scope_insufficient", 403, "This key is scoped to a different project.");
  }
}

/** Assert a permission at organisation level (members, settings, keys). */
export async function requireOrgPermission(
  orgId: string,
  permission: Permission,
  request?: Request,
): Promise<{ auth: AuthContext; role: Role; userId: string }> {
  const { auth, userId } = await requireUser(request);

  const membership = getMembership(orgId, userId);
  if (!membership) throw new DomainError("organization_not_found", 404);

  if (!can(membership.role, permission)) {
    throw new DomainError("forbidden", 403, `Your role (${membership.role}) cannot ${permission}.`);
  }

  if (auth.principal === "api-key") {
    throw new DomainError("scope_insufficient", 403, "API keys cannot manage an organisation.");
  }

  return { auth, role: membership.role, userId };
}

/** The organisation a caller lands in when they have not chosen one. */
export function defaultOrgFor(userId: string): string | null {
  return listOrganizationsForUser(userId)[0]?.id ?? null;
}

export async function loginUser(userId: string): Promise<void> {
  recordLogin(userId);
  await startSession(userId);
}
