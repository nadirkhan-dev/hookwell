import { scheduleForwardEvaluation } from "./alerts";
import { HOP_HEADER } from "./capture";
import { outboundHeaders } from "./http";
import { errorMessage, log } from "./log";
import { publish } from "./events";
import { getRequest, recordForwardOutcome } from "./repo";
import { checkTarget } from "./ssrf";
import type { RequestDetail } from "./types";

/**
 * Outbound delivery used by both auto-forwarding (FR-F2) and manual replay
 * (FR-F1). Redirects are followed manually so the SSRF guard can re-run on
 * every hop — `fetch`'s automatic following would happily land on a private
 * address after an initial public one (docs/SECURITY.md §3).
 */

export const DELIVERY_TIMEOUT_MS = 10_000;
export const MAX_REDIRECTS = 3;

export interface DeliveryResult {
  ok: boolean;
  status?: number;
  error?: string;
  durationMs: number;
}

export interface DeliveryOptions {
  /** Extra headers stamped onto the outbound request. */
  markers?: Record<string, string>;
  timeoutMs?: number;
}

function decodeBody(request: RequestDetail): BodyInit | undefined {
  if (request.method === "GET" || request.method === "HEAD") return undefined;
  if (request.bodyTruncated || request.body.length === 0) return undefined;
  if (request.bodyEncoding === "base64") {
    const buffer = Buffer.from(request.body, "base64");
    return new Uint8Array(buffer);
  }
  return request.body;
}

export async function deliver(
  request: RequestDetail,
  targetUrl: string,
  options: DeliveryOptions = {},
): Promise<DeliveryResult> {
  const started = Date.now();
  const elapsed = () => Date.now() - started;

  const allowed = await checkTarget(targetUrl);
  if (!allowed.ok) {
    return { ok: false, error: allowed.reason ?? "target not allowed", durationMs: elapsed() };
  }

  const headers = outboundHeaders(request.headers);
  for (const [name, value] of Object.entries(options.markers ?? {})) {
    headers.set(name, value);
  }

  const body = decodeBody(request);
  let url = targetUrl;

  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const response = await fetch(url, {
        method: request.method,
        headers,
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(options.timeoutMs ?? DELIVERY_TIMEOUT_MS),
      });

      const isRedirect = response.status >= 300 && response.status < 400;
      const location = response.headers.get("location");

      if (!isRedirect || !location) {
        // The response body is intentionally discarded: Hookwell records the
        // outcome, not the downstream service's data.
        await response.body?.cancel().catch(() => undefined);
        return { ok: true, status: response.status, durationMs: elapsed() };
      }

      if (hop === MAX_REDIRECTS) {
        await response.body?.cancel().catch(() => undefined);
        return { ok: false, error: "too many redirects", durationMs: elapsed() };
      }

      const next = new URL(location, url).toString();
      const nextAllowed = await checkTarget(next);
      if (!nextAllowed.ok) {
        await response.body?.cancel().catch(() => undefined);
        return {
          ok: false,
          error: `redirect blocked: ${nextAllowed.reason ?? "target not allowed"}`,
          durationMs: elapsed(),
        };
      }
      url = next;
    }

    /* c8 ignore next -- the loop always returns; this satisfies the type checker */
    return { ok: false, error: "too many redirects", durationMs: elapsed() };
  } catch (error) {
    const message =
      error instanceof Error && error.name === "TimeoutError"
        ? `timed out after ${options.timeoutMs ?? DELIVERY_TIMEOUT_MS}ms`
        : errorMessage(error);
    return { ok: false, error: message, durationMs: elapsed() };
  }
}

/**
 * Auto-forward a captured request and persist the outcome so the dashboard can
 * show whether delivery actually landed.
 */
export async function forwardRequest(
  requestId: string,
  targetUrl: string,
  hops: number,
): Promise<void> {
  const request = getRequest(requestId);
  if (!request) return;

  const result = await deliver(request, targetUrl, {
    markers: {
      "x-hookwell-forwarded": "1",
      [HOP_HEADER]: String(hops + 1),
    },
  });

  const updated = recordForwardOutcome(requestId, {
    status: result.ok ? result.status : undefined,
    error: result.ok ? undefined : (result.error ?? "delivery failed"),
    durationMs: result.durationMs,
  });

  if (updated) {
    publish({ type: "request.updated", endpointId: updated.endpointId, request: updated });
  }

  // Alert evaluation is scheduled rather than awaited: a Slack outage must not
  // hold up the next forward, and this is already off the capture response path.
  scheduleForwardEvaluation({
    endpointId: request.endpointId,
    failed: !result.ok || (result.status !== undefined && result.status >= 400),
    status: result.status,
    error: result.error,
  });

  log.info("forwarded", {
    reqId: requestId,
    target: targetUrl,
    status: result.status,
    ms: result.durationMs,
    error: result.error,
  });
}
