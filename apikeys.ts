import { createHash, timingSafeEqual } from "node:crypto";
import { getDb } from "./db";
import { newId, randomBase62 } from "./ids";
import { can, type Permission, type Role } from "./rbac";
import { API_SCOPES, isApiScope, type ApiScope } from "./scopes";
import { DomainError } from "./types";

/**
 * API keys for machine access.
 *
 * Format: `hw_live_<prefix>_<secret>`.
 *
 * Only the prefix (public, safe to display and index) and a SHA-256 hash of the
 * whole key are stored. The plaintext is returned exactly once, at creation, and
 * is unrecoverable afterwards — a database dump yields no working credentials.
 *
 * Both halves are base62, **not** base64url. base64url contains `_`, which is the
 * delimiter here: mixing them made roughly half of all generated keys fail to
 * parse and therefore fail to authenticate, for no visible reason. Base62 cannot
 * collide with the delimiter at all.
 *
 * SHA-256 rather than scrypt is deliberate here and would be wrong for passwords:
 * a 32-character random secret has ~190 bits of entropy, so there is nothing to
 * brute force, and every authenticated API request pays this cost.
 */

export const KEY_ENV = "live";
const PREFIX_LENGTH = 10; // ~59 bits — public, only needs to be a unique index
const SECRET_LENGTH = 40; // ~238 bits — the actual credential

export { API_SCOPES, isApiScope, type ApiScope };

/** Which role permission a caller must hold to grant each scope. */
const SCOPE_REQUIRES: Record<ApiScope, Permission> = {
  "endpoints:read": "endpoint:read",
  "endpoints:write": "endpoint:write",
  "requests:read": "request:read",
  "requests:write": "request:write",
  "analytics:read": "analytics:read",
  "projects:read": "project:read",
};

/** Which scope an API route requires. */
export const SCOPE_FOR_PERMISSION: Partial<Record<Permission, ApiScope>> = {
  "endpoint:read": "endpoints:read",
  "endpoint:write": "endpoints:write",
  "endpoint:delete": "endpoints:write",
  "request:read": "requests:read",
  "request:write": "requests:write",
  "analytics:read": "analytics:read",
  "project:read": "projects:read",
};

export interface ApiKey {
  id: string;
  orgId: string;
  projectId: string | null;
  name: string;
  prefix: string;
  scopes: ApiScope[];
  createdBy: string | null;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  rotatedFrom: string | null;
}

interface KeyRow {
  id: string;
  org_id: string;
  project_id: string | null;
  name: string;
  prefix: string;
  key_hash: string;
  scopes_json: string;
  created_by: string | null;
  created_at: string;
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  rotated_from: string | null;
}

function toApiKey(row: KeyRow): ApiKey {
  let scopes: ApiScope[] = [];
  try {
    const parsed: unknown = JSON.parse(row.scopes_json);
    if (Array.isArray(parsed)) scopes = parsed.filter(isApiScope);
  } catch {
    scopes = [];
  }

  return {
    id: row.id,
    orgId: row.org_id,
    projectId: row.project_id,
    name: row.name,
    prefix: row.prefix,
    scopes,
    createdBy: row.created_by,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    rotatedFrom: row.rotated_from,
  };
}

export function hashKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/**
 * Extract the public prefix from a presented key without trusting its shape.
 *
 * The alphabet is checked, not just the segment count: a key containing anything
 * outside base62 did not come from `createApiKey`, whatever its shape.
 */
const KEY_PATTERN = new RegExp(
  `^hw_${KEY_ENV}_([0-9A-Za-z]{${PREFIX_LENGTH}})_([0-9A-Za-z]{${SECRET_LENGTH}})$`,
);

export function prefixOf(key: string): string | null {
  return KEY_PATTERN.exec(key)?.[1] ?? null;
}

/**
 * A key may never grant more than its creator holds. Without this, a Developer
 * could mint an admin-capable key and escalate.
 */
export function narrowScopesToRole(requested: ApiScope[], role: Role): ApiScope[] {
  return [...new Set(requested)].filter((scope) => can(role, SCOPE_REQUIRES[scope]));
}

export function createApiKey(input: {
  orgId: string;
  projectId: string | null;
  name: string;
  scopes: ApiScope[];
  createdBy: string;
  expiresAt?: string | null;
  rotatedFrom?: string | null;
}): { apiKey: ApiKey; plaintext: string } {
  if (input.scopes.length === 0) {
    throw new DomainError("no_scopes", 400, "An API key needs at least one scope.");
  }

  const prefix = randomBase62(PREFIX_LENGTH);
  const secret = randomBase62(SECRET_LENGTH);
  const plaintext = `hw_${KEY_ENV}_${prefix}_${secret}`;
  const now = new Date().toISOString();
  const id = newId("key");

  getDb()
    .prepare(
      `INSERT INTO api_keys (id, org_id, project_id, name, prefix, key_hash, scopes_json,
                             created_by, created_at, expires_at, rotated_from)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.orgId,
      input.projectId,
      input.name.trim(),
      prefix,
      hashKey(plaintext),
      JSON.stringify(input.scopes),
      input.createdBy,
      now,
      input.expiresAt ?? null,
      input.rotatedFrom ?? null,
    );

  return {
    apiKey: {
      id,
      orgId: input.orgId,
      projectId: input.projectId,
      name: input.name.trim(),
      prefix,
      scopes: input.scopes,
      createdBy: input.createdBy,
      createdAt: now,
      expiresAt: input.expiresAt ?? null,
      lastUsedAt: null,
      revokedAt: null,
      rotatedFrom: input.rotatedFrom ?? null,
    },
    plaintext,
  };
}

export function listApiKeys(orgId: string, projectId?: string | null): ApiKey[] {
  const rows =
    projectId === undefined
      ? (getDb()
          .prepare("SELECT * FROM api_keys WHERE org_id = ? ORDER BY created_at DESC")
          .all(orgId) as KeyRow[])
      : (getDb()
          .prepare(
            `SELECT * FROM api_keys
              WHERE org_id = ? AND (project_id = ? OR project_id IS NULL)
              ORDER BY created_at DESC`,
          )
          .all(orgId, projectId) as KeyRow[]);

  return rows.map(toApiKey);
}

export function getApiKey(id: string): ApiKey | null {
  const row = getDb().prepare("SELECT * FROM api_keys WHERE id = ?").get(id) as KeyRow | undefined;
  return row ? toApiKey(row) : null;
}

export function revokeApiKey(id: string): boolean {
  return (
    getDb()
      .prepare("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
      .run(new Date().toISOString(), id).changes > 0
  );
}

export const DEFAULT_ROTATION_GRACE_HOURS = 24;

/**
 * Rotate a key: mint a successor with the same scopes and put the old one on a
 * countdown rather than killing it immediately.
 *
 * Instant revocation would mean rotation causes an outage for whatever is using
 * the key, which is precisely why people avoid rotating.
 */
export function rotateApiKey(
  id: string,
  graceHours = DEFAULT_ROTATION_GRACE_HOURS,
): { apiKey: ApiKey; plaintext: string; previousExpiresAt: string } | null {
  const existing = getApiKey(id);
  if (!existing || existing.revokedAt) return null;

  const previousExpiresAt = new Date(Date.now() + graceHours * 3_600_000).toISOString();

  const created = createApiKey({
    orgId: existing.orgId,
    projectId: existing.projectId,
    name: existing.name,
    scopes: existing.scopes,
    createdBy: existing.createdBy ?? "",
    expiresAt: existing.expiresAt,
    rotatedFrom: existing.id,
  });

  getDb().prepare("UPDATE api_keys SET expires_at = ? WHERE id = ?").run(previousExpiresAt, id);

  return { ...created, previousExpiresAt };
}

export interface VerifiedKey {
  apiKey: ApiKey;
}

/**
 * Verify a presented key.
 *
 * The lookup is by public prefix (indexed), then the full hash is compared in
 * constant time. Returns null for unknown, revoked, and expired keys alike —
 * nothing here should let a caller distinguish those cases.
 */
export function verifyApiKey(presented: string): VerifiedKey | null {
  const prefix = prefixOf(presented);
  if (!prefix) return null;

  const row = getDb().prepare("SELECT * FROM api_keys WHERE prefix = ?").get(prefix) as
    KeyRow | undefined;
  if (!row) return null;

  const expected = Buffer.from(row.key_hash, "hex");
  const actual = Buffer.from(hashKey(presented), "hex");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;

  const apiKey = toApiKey(row);
  if (apiKey.revokedAt) return null;
  if (apiKey.expiresAt && new Date(apiKey.expiresAt).getTime() <= Date.now()) return null;

  return { apiKey };
}

/**
 * Record usage. Throttled to once a minute per key: writing on every request
 * would put a database write on the read path of an otherwise read-only call.
 */
export function touchApiKey(id: string, lastUsedAt: string | null): void {
  if (lastUsedAt && Date.now() - new Date(lastUsedAt).getTime() < 60_000) return;
  getDb()
    .prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?")
    .run(new Date().toISOString(), id);
}

export function purgeExpiredKeys(): number {
  return getDb()
    .prepare("DELETE FROM api_keys WHERE expires_at IS NOT NULL AND expires_at < ?")
    .run(new Date(Date.now() - 30 * 86_400_000).toISOString()).changes;
}
