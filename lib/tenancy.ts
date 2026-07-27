import { createHash, randomBytes } from "node:crypto";
import { getDb } from "./db";
import { newId } from "./ids";
import { effectiveRole, type Role } from "./rbac";
import { DomainError } from "./types";

/**
 * Tenancy data access: users, organisations, memberships, invitations, projects.
 *
 * As with `lib/repo.ts`, every statement about these tables lives here so the
 * storage engine stays swappable and no route handler contains SQL.
 */

/* ── Types ─────────────────────────────────────────────────────────────── */

export interface User {
  id: string;
  email: string;
  name: string;
  isActive: boolean;
  isBootstrap: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface Organization {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
}

export interface Membership {
  id: string;
  orgId: string;
  userId: string;
  role: Role;
  createdAt: string;
}

export interface MemberView extends Membership {
  email: string;
  name: string;
  lastLoginAt: string | null;
}

export interface Project {
  id: string;
  orgId: string;
  name: string;
  slug: string;
  createdAt: string;
}

export interface Invitation {
  id: string;
  orgId: string;
  email: string;
  role: Role;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string | null;
  is_active: number;
  is_bootstrap: number;
  created_at: string;
  last_login_at: string | null;
}

function toUser(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    isActive: row.is_active === 1,
    isBootstrap: row.is_bootstrap === 1,
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
  };
}

/** Tokens are stored hashed: a leaked database must not yield working links. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function newToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function slugify(value: string, fallback = "workspace"): string {
  const slug = value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug.length >= 2 ? slug : fallback;
}

/* ── Users ─────────────────────────────────────────────────────────────── */

export function createUser(input: {
  email: string;
  name: string;
  passwordHash: string | null;
  isBootstrap?: boolean;
}): User {
  const now = new Date().toISOString();
  const id = newId("usr");
  const email = input.email.trim();

  try {
    getDb()
      .prepare(
        `INSERT INTO users (id, email, email_lower, name, password_hash, is_active,
                            is_bootstrap, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      )
      .run(
        id,
        email,
        email.toLowerCase(),
        input.name.trim(),
        input.passwordHash,
        input.isBootstrap ? 1 : 0,
        now,
        now,
      );
  } catch (error) {
    if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) {
      throw new DomainError("email_taken", 409);
    }
    throw error;
  }

  return {
    id,
    email,
    name: input.name.trim(),
    isActive: true,
    isBootstrap: input.isBootstrap ?? false,
    createdAt: now,
    lastLoginAt: null,
  };
}

export function getUser(id: string): User | null {
  const row = getDb().prepare("SELECT * FROM users WHERE id = ?").get(id) as UserRow | undefined;
  return row ? toUser(row) : null;
}

export function getUserByEmail(email: string): User | null {
  const row = getDb()
    .prepare("SELECT * FROM users WHERE email_lower = ?")
    .get(email.trim().toLowerCase()) as UserRow | undefined;
  return row ? toUser(row) : null;
}

/** Password hashes never travel with the `User` object; they are fetched on demand. */
export function getPasswordHash(userId: string): string | null {
  const row = getDb().prepare("SELECT password_hash FROM users WHERE id = ?").get(userId) as
    { password_hash: string | null } | undefined;
  return row?.password_hash ?? null;
}

export function setPasswordHash(userId: string, hash: string): void {
  getDb()
    .prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?")
    .run(hash, new Date().toISOString(), userId);
}

export function updateUserProfile(
  userId: string,
  patch: { name?: string; email?: string },
): User | null {
  const existing = getUser(userId);
  if (!existing) return null;

  const name = patch.name?.trim() ?? existing.name;
  const email = patch.email?.trim() ?? existing.email;

  try {
    getDb()
      .prepare("UPDATE users SET name = ?, email = ?, email_lower = ?, updated_at = ? WHERE id = ?")
      .run(name, email, email.toLowerCase(), new Date().toISOString(), userId);
  } catch (error) {
    if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) {
      throw new DomainError("email_taken", 409);
    }
    throw error;
  }

  return { ...existing, name, email };
}

export function recordLogin(userId: string): void {
  getDb()
    .prepare("UPDATE users SET last_login_at = ? WHERE id = ?")
    .run(new Date().toISOString(), userId);
}

export function countUsers(): number {
  return (getDb().prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;
}

export function setUserActive(userId: string, active: boolean): void {
  getDb()
    .prepare("UPDATE users SET is_active = ?, updated_at = ? WHERE id = ?")
    .run(active ? 1 : 0, new Date().toISOString(), userId);
}

/* ── Password resets ───────────────────────────────────────────────────── */

export const RESET_TTL_MINUTES = 60;

/**
 * Issue a reset token. Any outstanding token for the user is invalidated first,
 * so a stolen older link stops working the moment a new one is requested.
 */
export function createPasswordReset(userId: string): { token: string; expiresAt: string } {
  const db = getDb();
  db.prepare("UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL").run(
    new Date().toISOString(),
    userId,
  );

  const token = newToken();
  const expiresAt = new Date(Date.now() + RESET_TTL_MINUTES * 60_000).toISOString();

  db.prepare(
    `INSERT INTO password_resets (id, user_id, token_hash, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(newId("prt"), userId, hashToken(token), expiresAt, new Date().toISOString());

  return { token, expiresAt };
}

/** Consume a reset token. Returns the user id when the token was valid and unused. */
export function consumePasswordReset(token: string): string | null {
  const db = getDb();
  const row = db
    .prepare("SELECT id, user_id, expires_at, used_at FROM password_resets WHERE token_hash = ?")
    .get(hashToken(token)) as
    { id: string; user_id: string; expires_at: string; used_at: string | null } | undefined;

  if (!row || row.used_at) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;

  db.prepare("UPDATE password_resets SET used_at = ? WHERE id = ?").run(
    new Date().toISOString(),
    row.id,
  );
  return row.user_id;
}

/* ── Organisations and membership ──────────────────────────────────────── */

export function createOrganization(name: string, ownerId: string): Organization {
  const db = getDb();
  const now = new Date().toISOString();
  const base = slugify(name, "org");

  for (let attempt = 0; attempt < 20; attempt += 1) {
    const slug = attempt === 0 ? base : `${base}-${randomBytes(2).toString("hex")}`;
    const org: Organization = { id: newId("org"), name: name.trim(), slug, createdAt: now };

    try {
      db.transaction(() => {
        db.prepare(
          "INSERT INTO organizations (id, name, slug, created_at) VALUES (?, ?, ?, ?)",
        ).run(org.id, org.name, org.slug, now);

        db.prepare(
          "INSERT INTO memberships (id, org_id, user_id, role, created_at) VALUES (?, ?, ?, 'owner', ?)",
        ).run(newId("mem"), org.id, ownerId, now);
      })();
      return org;
    } catch (error) {
      if (!(error instanceof Error && error.message.includes("UNIQUE constraint failed")))
        throw error;
    }
  }

  throw new Error("could not allocate a unique organisation slug");
}

function mapOrg(row: { id: string; name: string; slug: string; created_at: string }): Organization {
  return { id: row.id, name: row.name, slug: row.slug, createdAt: row.created_at };
}

export function getOrganization(id: string): Organization | null {
  const row = getDb().prepare("SELECT * FROM organizations WHERE id = ?").get(id) as
    { id: string; name: string; slug: string; created_at: string } | undefined;
  return row ? mapOrg(row) : null;
}

export function renameOrganization(id: string, name: string): Organization | null {
  const org = getOrganization(id);
  if (!org) return null;
  getDb().prepare("UPDATE organizations SET name = ? WHERE id = ?").run(name.trim(), id);
  return { ...org, name: name.trim() };
}

export function deleteOrganization(id: string): boolean {
  return getDb().prepare("DELETE FROM organizations WHERE id = ?").run(id).changes > 0;
}

export function listOrganizationsForUser(userId: string): Array<Organization & { role: Role }> {
  const rows = getDb()
    .prepare(
      `SELECT o.*, m.role
         FROM organizations o
         JOIN memberships m ON m.org_id = o.id
        WHERE m.user_id = ?
        ORDER BY o.created_at ASC`,
    )
    .all(userId) as Array<{
    id: string;
    name: string;
    slug: string;
    created_at: string;
    role: Role;
  }>;

  return rows.map((row) => ({ ...mapOrg(row), role: row.role }));
}

export function getMembership(orgId: string, userId: string): Membership | null {
  const row = getDb()
    .prepare("SELECT * FROM memberships WHERE org_id = ? AND user_id = ?")
    .get(orgId, userId) as
    { id: string; org_id: string; user_id: string; role: Role; created_at: string } | undefined;

  return row
    ? {
        id: row.id,
        orgId: row.org_id,
        userId: row.user_id,
        role: row.role,
        createdAt: row.created_at,
      }
    : null;
}

export function listMembers(orgId: string): MemberView[] {
  const rows = getDb()
    .prepare(
      `SELECT m.*, u.email, u.name, u.last_login_at
         FROM memberships m
         JOIN users u ON u.id = m.user_id
        WHERE m.org_id = ?
        ORDER BY
          CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'developer' THEN 2 ELSE 3 END,
          u.name`,
    )
    .all(orgId) as Array<{
    id: string;
    org_id: string;
    user_id: string;
    role: Role;
    created_at: string;
    email: string;
    name: string;
    last_login_at: string | null;
  }>;

  return rows.map((row) => ({
    id: row.id,
    orgId: row.org_id,
    userId: row.user_id,
    role: row.role,
    createdAt: row.created_at,
    email: row.email,
    name: row.name,
    lastLoginAt: row.last_login_at,
  }));
}

export function addMember(orgId: string, userId: string, role: Role): Membership {
  const now = new Date().toISOString();
  const id = newId("mem");
  try {
    getDb()
      .prepare(
        "INSERT INTO memberships (id, org_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(id, orgId, userId, role, now);
  } catch (error) {
    if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) {
      throw new DomainError("already_a_member", 409);
    }
    throw error;
  }
  return { id, orgId, userId, role, createdAt: now };
}

export function countOwners(orgId: string): number {
  return (
    getDb()
      .prepare("SELECT COUNT(*) AS n FROM memberships WHERE org_id = ? AND role = 'owner'")
      .get(orgId) as { n: number }
  ).n;
}

/**
 * Change a member's role.
 *
 * Refuses to remove the last owner: an organisation with no owner cannot be
 * administered, deleted, or recovered by anyone.
 */
export function changeMemberRole(orgId: string, userId: string, role: Role): Membership | null {
  const membership = getMembership(orgId, userId);
  if (!membership) return null;

  if (membership.role === "owner" && role !== "owner" && countOwners(orgId) === 1) {
    throw new DomainError("last_owner", 409);
  }

  getDb()
    .prepare("UPDATE memberships SET role = ? WHERE org_id = ? AND user_id = ?")
    .run(role, orgId, userId);

  return { ...membership, role };
}

export function removeMember(orgId: string, userId: string): boolean {
  const membership = getMembership(orgId, userId);
  if (!membership) return false;

  if (membership.role === "owner" && countOwners(orgId) === 1) {
    throw new DomainError("last_owner", 409);
  }

  return (
    getDb().prepare("DELETE FROM memberships WHERE org_id = ? AND user_id = ?").run(orgId, userId)
      .changes > 0
  );
}

/* ── Invitations ───────────────────────────────────────────────────────── */

export const INVITE_TTL_DAYS = 7;

export function createInvitation(input: {
  orgId: string;
  email: string;
  role: Role;
  invitedBy: string;
}): { invitation: Invitation; token: string } {
  const token = newToken();
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000).toISOString();
  const id = newId("inv");

  getDb()
    .prepare(
      `INSERT INTO invitations (id, org_id, email, role, token_hash, invited_by, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.orgId,
      input.email.trim().toLowerCase(),
      input.role,
      hashToken(token),
      input.invitedBy,
      expiresAt,
      now,
    );

  return {
    invitation: {
      id,
      orgId: input.orgId,
      email: input.email.trim().toLowerCase(),
      role: input.role,
      expiresAt,
      acceptedAt: null,
      revokedAt: null,
      createdAt: now,
    },
    token,
  };
}

export function listInvitations(orgId: string): Invitation[] {
  const rows = getDb()
    .prepare(
      `SELECT id, org_id, email, role, expires_at, accepted_at, revoked_at, created_at
         FROM invitations WHERE org_id = ? ORDER BY created_at DESC`,
    )
    .all(orgId) as Array<{
    id: string;
    org_id: string;
    email: string;
    role: Role;
    expires_at: string;
    accepted_at: string | null;
    revoked_at: string | null;
    created_at: string;
  }>;

  return rows.map((row) => ({
    id: row.id,
    orgId: row.org_id,
    email: row.email,
    role: row.role,
    expiresAt: row.expires_at,
    acceptedAt: row.accepted_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  }));
}

export function revokeInvitation(orgId: string, id: string): boolean {
  return (
    getDb()
      .prepare(
        "UPDATE invitations SET revoked_at = ? WHERE id = ? AND org_id = ? AND accepted_at IS NULL",
      )
      .run(new Date().toISOString(), id, orgId).changes > 0
  );
}

/** Look up a pending invitation by its plaintext token. */
export function findInvitationByToken(
  token: string,
): (Invitation & { invitedBy: string | null }) | null {
  const row = getDb()
    .prepare("SELECT * FROM invitations WHERE token_hash = ?")
    .get(hashToken(token)) as
    | {
        id: string;
        org_id: string;
        email: string;
        role: Role;
        invited_by: string | null;
        expires_at: string;
        accepted_at: string | null;
        revoked_at: string | null;
        created_at: string;
      }
    | undefined;

  if (!row) return null;
  if (row.accepted_at || row.revoked_at) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;

  return {
    id: row.id,
    orgId: row.org_id,
    email: row.email,
    role: row.role,
    invitedBy: row.invited_by,
    expiresAt: row.expires_at,
    acceptedAt: null,
    revokedAt: null,
    createdAt: row.created_at,
  };
}

export function markInvitationAccepted(id: string): void {
  getDb()
    .prepare("UPDATE invitations SET accepted_at = ? WHERE id = ?")
    .run(new Date().toISOString(), id);
}

/* ── Projects ──────────────────────────────────────────────────────────── */

export function createProject(orgId: string, name: string): Project {
  const db = getDb();
  const now = new Date().toISOString();
  const base = slugify(name, "project");

  for (let attempt = 0; attempt < 20; attempt += 1) {
    const slug = attempt === 0 ? base : `${base}-${randomBytes(2).toString("hex")}`;
    const project: Project = { id: newId("prj"), orgId, name: name.trim(), slug, createdAt: now };
    try {
      db.prepare(
        "INSERT INTO projects (id, org_id, name, slug, created_at) VALUES (?, ?, ?, ?, ?)",
      ).run(project.id, orgId, project.name, slug, now);
      return project;
    } catch (error) {
      if (!(error instanceof Error && error.message.includes("UNIQUE constraint failed")))
        throw error;
    }
  }

  throw new Error("could not allocate a unique project slug");
}

function mapProject(row: {
  id: string;
  org_id: string;
  name: string;
  slug: string;
  created_at: string;
}): Project {
  return {
    id: row.id,
    orgId: row.org_id,
    name: row.name,
    slug: row.slug,
    createdAt: row.created_at,
  };
}

export function getProject(id: string): Project | null {
  const row = getDb().prepare("SELECT * FROM projects WHERE id = ?").get(id) as
    { id: string; org_id: string; name: string; slug: string; created_at: string } | undefined;
  return row ? mapProject(row) : null;
}

export interface ProjectWithStats extends Project {
  endpointCount: number;
  requestCount: number;
  lastReceivedAt: string | null;
}

export function listProjects(orgId: string): ProjectWithStats[] {
  const rows = getDb()
    .prepare(
      `SELECT p.*,
              (SELECT COUNT(*) FROM endpoints e WHERE e.project_id = p.id) AS endpoint_count,
              (SELECT COUNT(*) FROM requests r
                 JOIN endpoints e ON e.id = r.endpoint_id
                WHERE e.project_id = p.id) AS request_count,
              (SELECT MAX(r.received_at) FROM requests r
                 JOIN endpoints e ON e.id = r.endpoint_id
                WHERE e.project_id = p.id) AS last_received_at
         FROM projects p
        WHERE p.org_id = ?
        ORDER BY p.created_at ASC`,
    )
    .all(orgId) as Array<{
    id: string;
    org_id: string;
    name: string;
    slug: string;
    created_at: string;
    endpoint_count: number;
    request_count: number;
    last_received_at: string | null;
  }>;

  return rows.map((row) => ({
    ...mapProject(row),
    endpointCount: row.endpoint_count,
    requestCount: row.request_count,
    lastReceivedAt: row.last_received_at,
  }));
}

export function renameProject(id: string, name: string): Project | null {
  const project = getProject(id);
  if (!project) return null;
  getDb().prepare("UPDATE projects SET name = ? WHERE id = ?").run(name.trim(), id);
  return { ...project, name: name.trim() };
}

export function deleteProject(id: string): boolean {
  return getDb().prepare("DELETE FROM projects WHERE id = ?").run(id).changes > 0;
}

export function countProjects(orgId: string): number {
  return (
    getDb().prepare("SELECT COUNT(*) AS n FROM projects WHERE org_id = ?").get(orgId) as {
      n: number;
    }
  ).n;
}

/* ── Project-level role overrides ──────────────────────────────────────── */

export function setProjectRole(projectId: string, userId: string, role: Role | null): void {
  const db = getDb();
  if (role === null) {
    db.prepare("DELETE FROM project_members WHERE project_id = ? AND user_id = ?").run(
      projectId,
      userId,
    );
    return;
  }
  db.prepare(
    `INSERT INTO project_members (project_id, user_id, role, created_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(project_id, user_id) DO UPDATE SET role = excluded.role`,
  ).run(projectId, userId, role, new Date().toISOString());
}

export function getProjectRole(projectId: string, userId: string): Role | null {
  const row = getDb()
    .prepare("SELECT role FROM project_members WHERE project_id = ? AND user_id = ?")
    .get(projectId, userId) as { role: Role } | undefined;
  return row?.role ?? null;
}

/**
 * Resolve what a user may do on a project: their organisation role, narrowed by a
 * per-project override when one exists. Returns null when they have no access at
 * all, which callers must treat as "this project does not exist" rather than
 * "forbidden" — a 403 would confirm the id is real.
 */
export function resolveProjectAccess(
  projectId: string,
  userId: string,
): { project: Project; role: Role } | null {
  const project = getProject(projectId);
  if (!project) return null;

  const membership = getMembership(project.orgId, userId);
  if (!membership) return null;

  return { project, role: effectiveRole(membership.role, getProjectRole(projectId, userId)) };
}
