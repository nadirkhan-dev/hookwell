/**
 * Role-based access control.
 *
 * The entire authorisation policy lives in one table. Route handlers ask
 * `can(role, permission)` and never compare role strings themselves, so adding a
 * role or moving a capability is a single-file change that cannot leave a
 * forgotten `role === "admin"` behind in some handler.
 */

export const ROLES = ["owner", "admin", "developer", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  "project:read",
  "project:write",
  "project:delete",
  "endpoint:read",
  "endpoint:write",
  "endpoint:delete",
  "request:read",
  "request:write", // replay, delete, clear history
  "analytics:read",
  "apikey:read",
  "apikey:write",
  "alert:read",
  "alert:write",
  "member:read",
  "member:write", // invite, remove, change roles
  "org:write", // rename, settings
  "org:delete", // delete or transfer ownership
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const VIEWER: Permission[] = [
  "project:read",
  "endpoint:read",
  "request:read",
  "analytics:read",
  "alert:read",
  "member:read",
];

const DEVELOPER: Permission[] = [
  ...VIEWER,
  "endpoint:write",
  "endpoint:delete",
  "request:write",
  "apikey:read",
  "apikey:write",
  "alert:write",
];

const ADMIN: Permission[] = [
  ...DEVELOPER,
  "project:write",
  "project:delete",
  "member:write",
  "org:write",
];

const OWNER: Permission[] = [...ADMIN, "org:delete"];

const MATRIX: Record<Role, ReadonlySet<Permission>> = {
  viewer: new Set(VIEWER),
  developer: new Set(DEVELOPER),
  admin: new Set(ADMIN),
  owner: new Set(OWNER),
};

export function can(role: Role, permission: Permission): boolean {
  return MATRIX[role].has(permission);
}

export function permissionsFor(role: Role): Permission[] {
  return [...MATRIX[role]];
}

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

/** Roles ordered by authority, for comparisons like "may not promote above self". */
const RANK: Record<Role, number> = { viewer: 0, developer: 1, admin: 2, owner: 3 };

export function outranks(a: Role, b: Role): boolean {
  return RANK[a] > RANK[b];
}

export function atLeast(role: Role, minimum: Role): boolean {
  return RANK[role] >= RANK[minimum];
}

/**
 * Whether `actor` may assign `target` as a role.
 *
 * Owners may grant anything, including transferring ownership. Admins may manage
 * the team but must not be able to create an owner — that would let any admin
 * escalate to the top role, which is the same thing as having no owner role.
 */
export function canAssignRole(actor: Role, target: Role): boolean {
  if (!can(actor, "member:write")) return false;
  if (actor === "owner") return true;
  return target !== "owner";
}

/**
 * The effective role for a user on a project: a per-project override if one
 * exists, otherwise their organisation role.
 */
export function effectiveRole(orgRole: Role, projectRole?: Role | null): Role {
  return projectRole ?? orgRole;
}
