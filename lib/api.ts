import { ZodError } from "zod";
import { errorJson } from "./http";
import { errorMessage, log } from "./log";
import { DomainError } from "./types";

/**
 * Shared route-handler wrapper.
 *
 * Maps validation failures to 400 with field detail, domain errors to their own
 * status, and anything unexpected to a generic 500 — the message and stack stay
 * server-side so internals are never echoed to a caller.
 */
export async function handle(
  label: string,
  fn: () => Promise<Response> | Response,
): Promise<Response> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof ZodError) {
      return errorJson("invalid_request", 400, {
        issues: error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      });
    }

    if (error instanceof DomainError) {
      return errorJson(
        error.code,
        error.status,
        error.publicMessage ? { message: error.publicMessage } : undefined,
      );
    }

    log.error("unhandled route error", { route: label, error: errorMessage(error) });
    if (error instanceof Error && error.stack) console.error(error.stack);
    return errorJson("internal_error", 500);
  }
}

/** Parse a JSON body, turning malformed input into a clean 400 rather than a 500. */
export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new DomainError("invalid_json", 400);
  }
}
