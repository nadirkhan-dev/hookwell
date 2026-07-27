import type { NextRequest } from "next/server";
import type { HeaderPair } from "./types";

/** HTTP helpers shared by capture, replay, and forwarding. */

export function json(data: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: { "content-type": "application/json; charset=utf-8", ...(init.headers ?? {}) },
  });
}

export function errorJson(code: string, status: number, extra?: Record<string, unknown>): Response {
  return json({ error: code, ...extra }, { status });
}

/**
 * Headers that describe a specific connection or body framing. They must never
 * be copied onto an outbound request: the runtime recomputes them, and passing
 * a stale Content-Length or Host produces malformed or misrouted traffic.
 */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
  "accept-encoding",
  "expect",
]);

export function isHopByHopHeader(name: string): boolean {
  return HOP_BY_HOP.has(name.toLowerCase());
}

/** Copy captured headers onto an outbound request, dropping unsafe ones. */
export function outboundHeaders(headers: HeaderPair[]): Headers {
  const result = new Headers();
  for (const [name, value] of headers) {
    if (isHopByHopHeader(name)) continue;
    try {
      result.append(name, value);
    } catch {
      // `Headers` rejects illegal names/values (e.g. embedded CRLF). Skipping
      // them is the whole defence against header injection via replay (T7).
    }
  }
  return result;
}

/**
 * Snapshot the headers of an incoming request.
 *
 * A caveat worth knowing when reading captures: the Fetch `Headers` interface
 * normalises. Names are lower-cased, iteration is alphabetical, and repeated
 * headers are joined with ", " per RFC 9110 — so this is not a byte-exact
 * record of the wire order. `Set-Cookie` is the one header the spec keeps
 * separate, and `getSetCookie()` is used to preserve each value individually.
 * Everything the runtime exposes is captured; nothing is dropped or reordered
 * by Hookwell itself.
 */
export function collectHeaders(headers: Headers): HeaderPair[] {
  const pairs: HeaderPair[] = [];

  headers.forEach((value, name) => {
    if (name.toLowerCase() === "set-cookie") return;
    pairs.push([name, value]);
  });

  const setCookies = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [];
  for (const cookie of setCookies) {
    pairs.push(["set-cookie", cookie]);
  }

  return pairs;
}

/**
 * Best-effort source IP. Proxy headers are attacker-controllable, so this is
 * treated as a display hint and is never used for authorization — only for
 * rate-limit bucketing on the login route.
 */
export function clientIp(request: NextRequest | Request): string | null {
  const headers = request.headers;
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return headers.get("x-real-ip") ?? headers.get("cf-connecting-ip") ?? null;
}

export function isTextualContentType(contentType: string | null): boolean {
  if (!contentType) return true;
  const type = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (type.startsWith("text/")) return true;
  return [
    "application/json",
    "application/ld+json",
    "application/xml",
    "application/xhtml+xml",
    "application/x-www-form-urlencoded",
    "application/javascript",
    "application/graphql",
    "application/yaml",
    "application/x-yaml",
  ].includes(type);
}
