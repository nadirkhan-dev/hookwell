import { deliver, type DeliveryResult } from "./forward";
import { log } from "./log";
import { getRequest } from "./repo";
import { NotFoundError } from "./types";

/**
 * Manual replay (FR-F1): send a stored request at a target of the operator's
 * choosing. Unlike forwarding, the outcome is returned to the caller rather
 * than persisted — a replay is an experiment, not a delivery record.
 */
export async function replayRequest(requestId: string, targetUrl: string): Promise<DeliveryResult> {
  const request = getRequest(requestId);
  if (!request) throw new NotFoundError("request_not_found");

  const result = await deliver(request, targetUrl, {
    markers: { "x-hookwell-replay": "1" },
  });

  log.info("replayed", {
    reqId: requestId,
    target: targetUrl,
    status: result.status,
    ms: result.durationMs,
    error: result.error,
  });

  return result;
}
