import { randomBytes, randomInt } from "node:crypto";

/**
 * Identifier generation.
 *
 * Ids are prefixed base62 strings: self-describing in logs, URL-safe, and
 * free of sequence information that would leak traffic volume (docs/DECISIONS.md D9).
 */

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
const ID_BODY_LENGTH = 10;

function base62(length: number): string {
  // Rejection sampling keeps the distribution uniform: 256 is not a multiple
  // of 62, so naive modulo would bias the first few characters.
  const limit = Math.floor(256 / ALPHABET.length) * ALPHABET.length;
  let out = "";
  while (out.length < length) {
    const bytes = randomBytes(length * 2);
    for (const byte of bytes) {
      if (byte >= limit) continue;
      out += ALPHABET[byte % ALPHABET.length];
      if (out.length === length) break;
    }
  }
  return out;
}

/**
 * A random base62 string.
 *
 * Exported for credential generation. Base62 is deliberate where the value gets
 * embedded in a delimited format: base64url contains `-` and `_`, which collide
 * with common delimiters and silently corrupt parsing.
 */
export function randomBase62(length: number): string {
  return base62(length);
}

export function newEndpointId(): string {
  return `ep_${base62(ID_BODY_LENGTH)}`;
}

/**
 * Generic prefixed identifier for the tenancy tables (`usr`, `org`, `mem`, `prj`,
 * `inv`, `key`, `alr`, `nch`, and friends). Same properties as the endpoint id:
 * self-describing in logs, URL-safe, no sequence leakage.
 */
export function newId(prefix: string): string {
  return `${prefix}_${base62(ID_BODY_LENGTH)}`;
}

/**
 * ASCII-sortable base62. Note the ordering: digits, then UPPERCASE, then
 * lowercase, which is byte order. The `ALPHABET` above is *not* in byte order,
 * so it must never be used where lexicographic sorting matters.
 */
const SORTABLE = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

const SEQUENCE_WIDTH = 3;
const SEQUENCE_MAX = SORTABLE.length ** SEQUENCE_WIDTH; // 238,328 ids per ms

let lastTimestamp = 0;
let sequence = 0;

function encodeSequence(value: number): string {
  let out = "";
  let remainder = value;
  for (let i = 0; i < SEQUENCE_WIDTH; i += 1) {
    out = SORTABLE[remainder % SORTABLE.length] + out;
    remainder = Math.floor(remainder / SORTABLE.length);
  }
  return out;
}

/**
 * Request ids are lexicographically sortable and strictly monotonic:
 * base36 millisecond timestamp · monotonic sequence · random suffix.
 *
 * History is ordered by `(received_at DESC, id DESC)`. Requests captured in the
 * same millisecond tie on the timestamp, so the id breaks the tie — and it has
 * to mean "arrived later", or cursor pagination becomes non-deterministic under
 * exactly the burst traffic this tool exists to watch. A timestamp alone is not
 * enough (a whole burst can share one millisecond), so a per-process sequence
 * counter guarantees ordering within it. The random tail keeps ids unguessable.
 *
 * The base36 timestamp is a stable 8 characters until the year 2059.
 */
export function newRequestId(): string {
  const now = Date.now();

  if (now > lastTimestamp) {
    lastTimestamp = now;
    sequence = 0;
  } else {
    sequence += 1;
    if (sequence >= SEQUENCE_MAX) {
      // Borrow from the next millisecond rather than emit a non-monotonic id.
      lastTimestamp += 1;
      sequence = 0;
    }
  }

  return `rq_${lastTimestamp.toString(36)}${encodeSequence(sequence)}${base62(4)}`;
}

/**
 * Human-memorable slugs: two words plus four hex characters. The words make a
 * capture URL easy to read aloud during pairing; the suffix supplies the
 * entropy that keeps the URL unguessable.
 */
const ADJECTIVES = [
  "amber",
  "brisk",
  "calm",
  "clever",
  "copper",
  "crisp",
  "dusk",
  "eager",
  "fair",
  "glossy",
  "hazel",
  "ivory",
  "jolly",
  "keen",
  "lively",
  "mellow",
  "nimble",
  "olive",
  "plum",
  "quick",
  "rapid",
  "sable",
  "tidy",
  "umber",
  "vivid",
  "warm",
  "zesty",
  "bright",
  "cobalt",
  "dapper",
] as const;

const NOUNS = [
  "anchor",
  "beacon",
  "cascade",
  "dagger",
  "ember",
  "falcon",
  "gadget",
  "harbor",
  "inlet",
  "jetty",
  "kernel",
  "lantern",
  "meadow",
  "nebula",
  "orbit",
  "pylon",
  "quarry",
  "ripple",
  "socket",
  "tunnel",
  "vector",
  "willow",
  "yarrow",
  "zenith",
  "bridge",
  "cipher",
  "domain",
  "engine",
  "forge",
  "gateway",
] as const;

function pick<T>(list: readonly T[]): T {
  const item = list[randomInt(list.length)];
  /* c8 ignore next -- randomInt is bounded by list.length; guard satisfies the type checker */
  if (item === undefined) throw new Error("empty word list");
  return item;
}

export function newSlug(): string {
  const suffix = randomBytes(2).toString("hex");
  return `${pick(ADJECTIVES)}-${pick(NOUNS)}-${suffix}`;
}

/** Slugs accepted by the capture route. */
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;

export function isValidSlug(slug: string): boolean {
  return SLUG_PATTERN.test(slug);
}
