import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";

/**
 * Password hashing.
 *
 * `scrypt` ships with Node, so this adds no dependency, and it is memory-hard —
 * the property that makes GPU cracking expensive and that plain SHA-family hashes
 * lack entirely.
 *
 * Stored format: `scrypt$N$r$p$keylen$salt$hash`, all base64url. Recording the
 * parameters alongside the hash means the cost can be raised later without
 * invalidating anyone's existing password: an old hash still verifies with its own
 * parameters, and `needsRehash` reports when it should be upgraded on next login.
 */

/**
 * `promisify(scrypt)` resolves to the three-argument overload, which cannot carry
 * cost parameters, so the callback is wrapped by hand instead.
 */
function scryptAsync(
  password: string,
  salt: Buffer,
  keylen: number,
  options: ScryptOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, options, (error, derived) =>
      error ? reject(error) : resolve(derived),
    );
  });
}

/** Cost parameters. N=16384 keeps a hash around 100 ms on modest hardware. */
const PARAMS = { N: 16_384, r: 8, p: 1, keylen: 64 } as const;

/** scrypt allocates roughly 128·N·r bytes; the default 32 MiB cap is too low for N=16384. */
const MAX_MEMORY = 64 * 1024 * 1024;

const SALT_BYTES = 16;

export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 200;

function b64(buffer: Buffer): string {
  return buffer.toString("base64url");
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const derived = await scryptAsync(password.normalize("NFKC"), salt, PARAMS.keylen, {
    N: PARAMS.N,
    r: PARAMS.r,
    p: PARAMS.p,
    maxmem: MAX_MEMORY,
  });

  return ["scrypt", PARAMS.N, PARAMS.r, PARAMS.p, PARAMS.keylen, b64(salt), b64(derived)].join("$");
}

/**
 * Verify a password against a stored hash.
 *
 * Never throws on a malformed hash — a corrupted row should read as "wrong
 * password", not as a 500 that tells an attacker something interesting.
 */
export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  if (!stored) return false;

  const parts = stored.split("$");
  if (parts.length !== 7 || parts[0] !== "scrypt") return false;

  const [, nRaw, rRaw, pRaw, keylenRaw, saltRaw, hashRaw] = parts as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];

  const N = Number(nRaw);
  const r = Number(rRaw);
  const p = Number(pRaw);
  const keylen = Number(keylenRaw);

  if (![N, r, p, keylen].every((value) => Number.isInteger(value) && value > 0)) return false;
  // Refuse absurd parameters from a tampered row: they would be a denial of
  // service against our own login endpoint.
  if (N > 1 << 20 || r > 32 || p > 16 || keylen > 256) return false;

  try {
    const salt = Buffer.from(saltRaw, "base64url");
    const expected = Buffer.from(hashRaw, "base64url");
    if (expected.length !== keylen) return false;

    const derived = await scryptAsync(password.normalize("NFKC"), salt, keylen, {
      N,
      r,
      p,
      maxmem: MAX_MEMORY,
    });

    return timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

/** True when a stored hash used weaker parameters than the current policy. */
export function needsRehash(stored: string | null): boolean {
  if (!stored) return false;
  const parts = stored.split("$");
  if (parts.length !== 7 || parts[0] !== "scrypt") return true;
  return Number(parts[1]) < PARAMS.N || Number(parts[2]) < PARAMS.r;
}

/**
 * Reject the passwords that actually get compromised.
 *
 * Length is the dominant factor, so the floor is 10 rather than the traditional 8
 * with a symbol-soup rule that mostly produces `Password1!`.
 */
export function validatePasswordStrength(password: string): { ok: boolean; reason?: string } {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return { ok: false, reason: `Use at least ${MIN_PASSWORD_LENGTH} characters.` };
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return { ok: false, reason: `Keep it under ${MAX_PASSWORD_LENGTH} characters.` };
  }
  if (/^\s+$/.test(password)) {
    return { ok: false, reason: "A password cannot be only whitespace." };
  }

  const COMMON = new Set([
    "password",
    "password1",
    "password123",
    "12345678",
    "123456789",
    "1234567890",
    "qwertyuiop",
    "letmein123",
    "iloveyou1",
    "administrator",
    "changeme123",
    "hookwell123",
  ]);
  if (COMMON.has(password.toLowerCase())) {
    return { ok: false, reason: "That password is too common. Choose something less guessable." };
  }

  if (/^(.)\1+$/.test(password)) {
    return { ok: false, reason: "A single repeated character is not a password." };
  }

  return { ok: true };
}
