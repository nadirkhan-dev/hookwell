import { schedule } from "./background";
import { publish } from "./events";
import { env } from "./env";
import { forwardRequest } from "./forward";
import { clientIp, collectHeaders, isTextualContentType } from "./http";
import { log } from "./log";
import { captureLimiter } from "./ratelimit";
import { getEndpointBySlug, insertRequest } from "./repo";
import type { Endpoint, RequestSummary } from "./types";

/**
 * The capture hot path (FR-C1 … FR-C10).
 *
 * Ordering matters: resolve → rate-limit → read (bounded) → store+prune in one
 * transaction → publish to the live feed → schedule forwarding → respond. The
 * outbound delivery deliberately happens after the response is produced so a
 * slow target can never back-pressure the sender (docs/DECISIONS.md D8).
 */

export const HOP_HEADER = "x-hookwell-hops";
export const MAX_HOPS = 3;

export type CaptureOutcome =
  | { status: "captured"; request: RequestSummary }
  | { status: "too_large"; request: RequestSummary }
  | { status: "unknown_endpoint" }
  | { status: "rate_limited"; retryAfterSeconds: number };

interface CaptureInput {
  slug: string;
  request: Request;
  /** Sub-path after `/h/<slug>`, e.g. `/orders/42`. */
  subPath?: string;
}

/**
 * Read the body with a hard ceiling. `Content-Length` is a hint only — a
 * hostile sender can lie or omit it — so the stream is also counted as it is
 * consumed and abandoned the moment it crosses the limit.
 */
async function readBoundedBody(
  request: Request,
  limit: number,
): Promise<{ bytes: Uint8Array; truncated: boolean; size: number }> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > limit) {
    return { bytes: new Uint8Array(0), truncated: true, size: declared };
  }

  const body = request.body;
  if (!body) return { bytes: new Uint8Array(0), truncated: false, size: 0 };

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => undefined);
        return { bytes: new Uint8Array(0), truncated: true, size };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { bytes, truncated: false, size };
}

/** Decide how to persist the payload so it round-trips byte-identically (FR-C5). */
function encodeBody(
  bytes: Uint8Array,
  contentType: string | null,
): { body: string; encoding: "utf8" | "base64" } {
  if (bytes.byteLength === 0) return { body: "", encoding: "utf8" };

  if (isTextualContentType(contentType)) {
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    // A replacement character means the bytes were not valid UTF-8 after all;
    // fall back to base64 rather than silently corrupting the evidence.
    if (!text.includes("\uFFFD")) return { body: text, encoding: "utf8" };
  }

  return { body: Buffer.from(bytes).toString("base64"), encoding: "base64" };
}

export async function captureRequest({
  slug,
  request,
  subPath = "",
}: CaptureInput): Promise<CaptureOutcome> {
  const endpoint = getEndpointBySlug(slug);
  if (!endpoint) return { status: "unknown_endpoint" };

  const limit = captureLimiter().check(endpoint.id);
  if (!limit.allowed) {
    return {
      status: "rate_limited",
      retryAfterSeconds: Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000)),
    };
  }

  const url = new URL(request.url);
  const contentType = request.headers.get("content-type");
  const { bytes, truncated, size } = await readBoundedBody(request, env.MAX_BODY_BYTES);
  const { body, encoding } = encodeBody(bytes, contentType);

  const summary = insertRequest({
    endpointId: endpoint.id,
    method: request.method.toUpperCase(),
    path: `/h/${slug}${subPath}`,
    query: url.searchParams.toString(),
    headers: collectHeaders(request.headers),
    body,
    bodyEncoding: encoding,
    bodyTruncated: truncated,
    contentType,
    sizeBytes: size,
    ip: clientIp(request),
  });

  publish({ type: "request.new", endpointId: endpoint.id, request: summary });

  log.info("captured", {
    reqId: summary.id,
    endpoint: endpoint.slug,
    method: summary.method,
    bytes: size,
    truncated,
  });

  if (!truncated) scheduleForward(endpoint, summary, request.headers);

  return truncated
    ? { status: "too_large", request: summary }
    : { status: "captured", request: summary };
}

/** Kick off auto-forwarding unless it is disabled or would create a loop (FR-C10). */
function scheduleForward(endpoint: Endpoint, summary: RequestSummary, headers: Headers): void {
  if (!endpoint.forwardUrl) return;

  const hops = Number(headers.get(HOP_HEADER) ?? "0");
  if (Number.isFinite(hops) && hops >= MAX_HOPS) {
    log.warn("forward suppressed: hop limit reached", { reqId: summary.id, hops });
    return;
  }

  const target = endpoint.forwardUrl;
  schedule(() => forwardRequest(summary.id, target, Number.isFinite(hops) ? hops : 0));
}
