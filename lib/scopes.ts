/**
 * API key scopes.
 *
 * Deliberately dependency-free: the settings UI needs this list, and importing
 * it from `lib/apikeys` would drag `node:crypto` and the database layer into the
 * browser bundle. Pure domain constants belong in a module that anything can
 * import.
 */

export const API_SCOPES = [
  "endpoints:read",
  "endpoints:write",
  "requests:read",
  "requests:write",
  "analytics:read",
  "projects:read",
] as const;

export type ApiScope = (typeof API_SCOPES)[number];

/** Plain-language description of each scope, for the key-creation form. */
export const SCOPE_DESCRIPTIONS: Record<ApiScope, string> = {
  "endpoints:read": "List endpoints and read their settings",
  "endpoints:write": "Create, rename, and delete endpoints",
  "requests:read": "Read captured requests and their payloads",
  "requests:write": "Replay, delete, and clear captured requests",
  "analytics:read": "Read analytics for the project",
  "projects:read": "Read project details",
};

export function isApiScope(value: unknown): value is ApiScope {
  return typeof value === "string" && (API_SCOPES as readonly string[]).includes(value);
}
