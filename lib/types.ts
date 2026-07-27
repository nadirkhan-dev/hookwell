/** Domain types shared by the data layer, API routes, and UI components. */

export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

export type HttpMethod = (typeof HTTP_METHODS)[number];

export type BodyEncoding = "utf8" | "base64";

/**
 * A header list rather than a map. See `collectHeaders` in lib/http.ts for what
 * the HTTP runtime normalises before Hookwell ever sees the request.
 */
export type HeaderPair = [name: string, value: string];

export interface Endpoint {
  id: string;
  /** Owning project. Every endpoint belongs to exactly one (Hookwell 2.0). */
  projectId: string;
  name: string;
  slug: string;
  forwardUrl: string | null;
  createdAt: string;
}

export interface EndpointWithStats extends Endpoint {
  requestCount: number;
  lastReceivedAt: string | null;
}

export interface RequestSummary {
  id: string;
  endpointId: string;
  method: string;
  path: string;
  query: string;
  contentType: string | null;
  sizeBytes: number;
  bodyTruncated: boolean;
  ip: string | null;
  receivedAt: string;
  forwardStatus: number | null;
  forwardError: string | null;
  forwardDurationMs: number | null;
}

export interface RequestDetail extends RequestSummary {
  headers: HeaderPair[];
  body: string;
  bodyEncoding: BodyEncoding;
}

export interface HistoryQuery {
  method?: string;
  q?: string;
  limit: number;
  before?: string;
}

export interface HistoryPage {
  requests: RequestSummary[];
  nextCursor: string | null;
}

/** Errors that map to a specific HTTP status instead of a generic 500. */
export class DomainError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    /** Safe to show a caller; never include internals. */
    readonly publicMessage?: string,
  ) {
    super(publicMessage ?? code);
    this.name = "DomainError";
  }
}

export class NotFoundError extends DomainError {
  constructor(code = "not_found") {
    super(code, 404);
  }
}
