/**
 * Stateless session cookies (docs/DECISIONS.md D4).
 *
 * Value format: `v2.<userId>.<expiryEpochSeconds>.<base64url HMAC-SHA-256>`
 *
 * The `v1` form from Hookwell 1.0 carried no user id. It is still verified, and
 * resolves to the bootstrap account, so upgrading does not sign everybody out
 * mid-session.
 *
 * This module uses **only** Web Crypto, no Node built-ins, so `middleware.ts`
 * can run it on the Edge runtime and share exactly one verification code path
 * with the Node route handlers. Rotating ADMIN_TOKEN (or SESSION_SECRET)
 * invalidates every issued session.
 */

export const SESSION_COOKIE = "hw_session";
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

const encoder = new TextEncoder();
const keyCache = new Map<string, CryptoKey>();

async function hmacKey(secret: string): Promise<CryptoKey> {
  const cached = keyCache.get(secret);
  if (cached) return cached;

  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  keyCache.set(secret, key);
  return key;
}

function toBase64Url(bytes: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sign(payload: string, secret: string): Promise<string> {
  const signature = await crypto.subtle.sign(
    "HMAC",
    await hmacKey(secret),
    encoder.encode(payload),
  );
  return toBase64Url(signature);
}

/** Length-invariant string comparison — never short-circuits on first mismatch. */
export function timingSafeEqualString(a: string, b: string): boolean {
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  // Compare a fixed-size digest-like accumulation over the longer of the two so
  // that neither length nor content leaks through timing.
  const length = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < length; i += 1) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}

/**
 * Create a signed session value that expires `ttlSeconds` from now.
 *
 * The user id is part of the signed payload, so it cannot be swapped for someone
 * else's without invalidating the signature.
 */
export async function createSessionValue(
  secret: string,
  userId: string,
  ttlSeconds: number = SESSION_TTL_SECONDS,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<string> {
  if (userId.includes(".")) throw new Error("user id must not contain a dot");
  const expiry = nowSeconds + ttlSeconds;
  const payload = `v2.${userId}.${expiry}`;
  return `${payload}.${await sign(payload, secret)}`;
}

export interface SessionVerification {
  valid: boolean;
  userId?: string;
  expiresAt?: number;
  /** True for a session issued by Hookwell 1.0, which carried no user id. */
  legacy?: boolean;
}

/**
 * Verify signature and expiry, and recover the user id.
 *
 * Runs in Edge middleware as well as in Node, so it must stay on Web Crypto and
 * must never touch the database. Whether the recovered user still exists is a
 * question for the Node layer (`lib/authz.ts`).
 */
export async function verifySessionValue(
  value: string | undefined | null,
  secret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<SessionVerification> {
  if (!value) return { valid: false };

  const parts = value.split(".");

  // v1: `v1.<expiry>.<sig>` — issued before accounts existed.
  if (parts.length === 3) {
    const [version, expiryRaw, signature] = parts as [string, string, string];
    if (version !== "v1" || !/^\d+$/.test(expiryRaw)) return { valid: false };

    const expected = await sign(`${version}.${expiryRaw}`, secret);
    if (!timingSafeEqualString(signature, expected)) return { valid: false };

    const expiresAt = Number(expiryRaw);
    if (expiresAt <= nowSeconds) return { valid: false };

    return { valid: true, expiresAt, legacy: true };
  }

  // v2: `v2.<userId>.<expiry>.<sig>`
  if (parts.length === 4) {
    const [version, userId, expiryRaw, signature] = parts as [string, string, string, string];
    if (version !== "v2" || !/^\d+$/.test(expiryRaw) || userId.length === 0) {
      return { valid: false };
    }

    const expected = await sign(`${version}.${userId}.${expiryRaw}`, secret);
    if (!timingSafeEqualString(signature, expected)) return { valid: false };

    const expiresAt = Number(expiryRaw);
    if (expiresAt <= nowSeconds) return { valid: false };

    return { valid: true, userId, expiresAt };
  }

  return { valid: false };
}

/**
 * The signing key. Falls back to a domain-separated derivation from
 * ADMIN_TOKEN so a working default exists without a second required secret.
 */
export function sessionSecretFrom(adminToken: string, sessionSecret?: string): string {
  return sessionSecret ?? `hookwell.session.v1:${adminToken}`;
}

/** Read a cookie value out of a raw `Cookie` header. */
export function readCookie(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) {
      return decodeURIComponent(part.slice(index + 1).trim());
    }
  }
  return undefined;
}
