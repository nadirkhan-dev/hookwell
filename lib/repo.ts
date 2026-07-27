import { getDb } from "./db";
import { env } from "./env";
import { newEndpointId, newRequestId, newSlug } from "./ids";
import {
  type Endpoint,
  type EndpointWithStats,
  type HeaderPair,
  type HistoryPage,
  type HistoryQuery,
  type RequestDetail,
  type RequestSummary,
} from "./types";

/**
 * Data access layer. Every SQL statement in the application lives here, so the
 * storage engine can be swapped (see docs/DECISIONS.md D2) without touching
 * route handlers or the capture pipeline.
 */

interface EndpointRow {
  id: string;
  project_id: string;
  name: string;
  slug: string;
  forward_url: string | null;
  created_at: string;
}

interface EndpointStatsRow extends EndpointRow {
  request_count: number;
  last_received_at: string | null;
}

interface RequestRow {
  id: string;
  endpoint_id: string;
  method: string;
  path: string;
  query: string;
  headers_json: string;
  body: string;
  body_encoding: string;
  body_truncated: number;
  content_type: string | null;
  size_bytes: number;
  ip: string | null;
  received_at: string;
  forward_status: number | null;
  forward_error: string | null;
  forward_duration_ms: number | null;
}

type RequestSummaryRow = Omit<RequestRow, "headers_json" | "body" | "body_encoding">;

const SUMMARY_COLUMNS = `
  id, endpoint_id, method, path, query, body_truncated, content_type,
  size_bytes, ip, received_at, forward_status, forward_error, forward_duration_ms
`;

function toEndpoint(row: EndpointRow): Endpoint {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    slug: row.slug,
    forwardUrl: row.forward_url,
    createdAt: row.created_at,
  };
}

function toSummary(row: RequestSummaryRow): RequestSummary {
  return {
    id: row.id,
    endpointId: row.endpoint_id,
    method: row.method,
    path: row.path,
    query: row.query,
    contentType: row.content_type,
    sizeBytes: row.size_bytes,
    bodyTruncated: row.body_truncated === 1,
    ip: row.ip,
    receivedAt: row.received_at,
    forwardStatus: row.forward_status,
    forwardError: row.forward_error,
    forwardDurationMs: row.forward_duration_ms,
  };
}

function parseHeaders(json: string): HeaderPair[] {
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (pair): pair is HeaderPair =>
        Array.isArray(pair) &&
        pair.length === 2 &&
        typeof pair[0] === "string" &&
        typeof pair[1] === "string",
    );
  } catch {
    return [];
  }
}

function toDetail(row: RequestRow): RequestDetail {
  return {
    ...toSummary(row),
    headers: parseHeaders(row.headers_json),
    body: row.body,
    bodyEncoding: row.body_encoding === "base64" ? "base64" : "utf8",
  };
}

/* ── Endpoints ─────────────────────────────────────────────────────────── */

export function createEndpoint(projectId: string, name: string): Endpoint {
  const db = getDb();
  const insert = db.prepare(
    `INSERT INTO endpoints (id, project_id, name, slug, forward_url, created_at)
     VALUES (?, ?, ?, ?, NULL, ?)`,
  );

  // Slug collisions are astronomically unlikely, but a unique index is only
  // useful if the writer actually handles the constraint.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const endpoint: Endpoint = {
      id: newEndpointId(),
      projectId,
      name,
      slug: newSlug(),
      forwardUrl: null,
      createdAt: new Date().toISOString(),
    };
    try {
      insert.run(endpoint.id, projectId, endpoint.name, endpoint.slug, endpoint.createdAt);
      return endpoint;
    } catch (error) {
      const isUnique = error instanceof Error && error.message.includes("UNIQUE constraint failed");
      if (!isUnique) throw error;
    }
  }
  throw new Error("could not allocate a unique endpoint slug");
}

/** Endpoints in one project. Scoping happens here, never in a route handler. */
export function listEndpoints(projectId: string): EndpointWithStats[] {
  const rows = getDb()
    .prepare(
      `SELECT e.*,
              COUNT(r.id)        AS request_count,
              MAX(r.received_at) AS last_received_at
         FROM endpoints e
         LEFT JOIN requests r ON r.endpoint_id = e.id
        WHERE e.project_id = ?
        GROUP BY e.id
        ORDER BY e.created_at DESC`,
    )
    .all(projectId) as EndpointStatsRow[];

  return rows.map((row) => ({
    ...toEndpoint(row),
    requestCount: row.request_count,
    lastReceivedAt: row.last_received_at,
  }));
}

export function getEndpoint(id: string): Endpoint | null {
  const row = getDb().prepare("SELECT * FROM endpoints WHERE id = ?").get(id) as
    EndpointRow | undefined;
  return row ? toEndpoint(row) : null;
}

export function getEndpointBySlug(slug: string): Endpoint | null {
  const row = getDb().prepare("SELECT * FROM endpoints WHERE slug = ?").get(slug) as
    EndpointRow | undefined;
  return row ? toEndpoint(row) : null;
}

export function getEndpointStats(id: string): EndpointWithStats | null {
  const row = getDb()
    .prepare(
      `SELECT e.*,
              COUNT(r.id)        AS request_count,
              MAX(r.received_at) AS last_received_at
         FROM endpoints e
         LEFT JOIN requests r ON r.endpoint_id = e.id
        WHERE e.id = ?
        GROUP BY e.id`,
    )
    .get(id) as EndpointStatsRow | undefined;

  if (!row) return null;
  return {
    ...toEndpoint(row),
    requestCount: row.request_count,
    lastReceivedAt: row.last_received_at,
  };
}

export function updateEndpoint(
  id: string,
  patch: { name?: string; forwardUrl?: string | null },
): Endpoint | null {
  const existing = getEndpoint(id);
  if (!existing) return null;

  const name = patch.name ?? existing.name;
  const forwardUrl = patch.forwardUrl === undefined ? existing.forwardUrl : patch.forwardUrl;

  getDb()
    .prepare("UPDATE endpoints SET name = ?, forward_url = ? WHERE id = ?")
    .run(name, forwardUrl, id);

  return { ...existing, name, forwardUrl };
}

export function deleteEndpoint(id: string): boolean {
  insertsSincePrune.delete(id);
  return getDb().prepare("DELETE FROM endpoints WHERE id = ?").run(id).changes > 0;
}

/* ── Requests ──────────────────────────────────────────────────────────── */

export interface NewRequestInput {
  endpointId: string;
  method: string;
  path: string;
  query: string;
  headers: HeaderPair[];
  body: string;
  bodyEncoding: "utf8" | "base64";
  bodyTruncated: boolean;
  contentType: string | null;
  sizeBytes: number;
  ip: string | null;
}

/**
 * How often the retention prune runs, measured in inserts per endpoint.
 *
 * Pruning inside every insert costs roughly fifteen times the insert itself:
 * the `NOT IN (SELECT … LIMIT cap)` subquery walks the whole retained window
 * on every single capture. Measured on the reference container, insert p50
 * went from 0.33 ms to 0.02 ms by batching it (docs/PERFORMANCE.md).
 *
 * The trade-off is a slightly soft cap: an endpoint holds at most
 * `MAX_REQUESTS_PER_ENDPOINT + PRUNE_INTERVAL - 1` rows between prunes, which
 * is a bounded and documented overshoot rather than unbounded growth.
 */
export const PRUNE_INTERVAL = 50;

/**
 * Per-endpoint insert counters. In-memory and per-process, which suits the
 * single-node design: losing them on restart simply means the next insert for
 * each endpoint prunes, which is harmless.
 */
const insertsSincePrune = new Map<string, number>();

/**
 * Insert a captured request, pruning the endpoint's history to the retention
 * cap periodically, in one transaction (FR-C3, FR-C8).
 */
export function insertRequest(input: NewRequestInput): RequestSummary {
  const db = getDb();
  const id = newRequestId();
  const receivedAt = new Date().toISOString();

  const insert = db.prepare(
    `INSERT INTO requests
       (id, endpoint_id, method, path, query, headers_json, body, body_encoding,
        body_truncated, content_type, size_bytes, ip, received_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  const prune = db.prepare(
    `DELETE FROM requests
      WHERE endpoint_id = ?
        AND id NOT IN (
          SELECT id FROM requests
           WHERE endpoint_id = ?
           ORDER BY received_at DESC, id DESC
           LIMIT ?
        )`,
  );

  const seen = (insertsSincePrune.get(input.endpointId) ?? 0) % PRUNE_INTERVAL;
  insertsSincePrune.set(input.endpointId, seen + 1);
  const shouldPrune = seen === 0;

  db.transaction(() => {
    insert.run(
      id,
      input.endpointId,
      input.method,
      input.path,
      input.query,
      JSON.stringify(input.headers),
      input.body,
      input.bodyEncoding,
      input.bodyTruncated ? 1 : 0,
      input.contentType,
      input.sizeBytes,
      input.ip,
      receivedAt,
    );
    if (shouldPrune) prune.run(input.endpointId, input.endpointId, env.MAX_REQUESTS_PER_ENDPOINT);
  })();

  return {
    id,
    endpointId: input.endpointId,
    method: input.method,
    path: input.path,
    query: input.query,
    contentType: input.contentType,
    sizeBytes: input.sizeBytes,
    bodyTruncated: input.bodyTruncated,
    ip: input.ip,
    receivedAt,
    forwardStatus: null,
    forwardError: null,
    forwardDurationMs: null,
  };
}

export function getRequest(id: string): RequestDetail | null {
  const row = getDb().prepare("SELECT * FROM requests WHERE id = ?").get(id) as
    RequestRow | undefined;
  return row ? toDetail(row) : null;
}

export function getRequestSummary(id: string): RequestSummary | null {
  const row = getDb().prepare(`SELECT ${SUMMARY_COLUMNS} FROM requests WHERE id = ?`).get(id) as
    RequestSummaryRow | undefined;
  return row ? toSummary(row) : null;
}

/**
 * Cursor pagination over `(received_at, id)` — the same composite ordering as
 * the covering index, so pages stay stable while new requests arrive (FR-I1).
 */
export function listRequests(endpointId: string, query: HistoryQuery): HistoryPage {
  const conditions = ["endpoint_id = ?"];
  const params: (string | number)[] = [endpointId];

  if (query.method) {
    conditions.push("method = ?");
    params.push(query.method.toUpperCase());
  }

  if (query.q) {
    conditions.push(
      "(path LIKE ? ESCAPE '\\' OR query LIKE ? ESCAPE '\\' OR (body_encoding = 'utf8' AND body LIKE ? ESCAPE '\\'))",
    );
    const needle = `%${query.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    params.push(needle, needle, needle);
  }

  if (query.before) {
    const [receivedAt, id] = splitCursor(query.before);
    conditions.push("(received_at < ? OR (received_at = ? AND id < ?))");
    params.push(receivedAt, receivedAt, id);
  }

  const limit = Math.min(Math.max(query.limit, 1), 200);
  params.push(limit + 1);

  const rows = getDb()
    .prepare(
      `SELECT ${SUMMARY_COLUMNS}
         FROM requests
        WHERE ${conditions.join(" AND ")}
        ORDER BY received_at DESC, id DESC
        LIMIT ?`,
    )
    .all(...params) as RequestSummaryRow[];

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const last = page.at(-1);

  return {
    requests: page.map(toSummary),
    nextCursor: hasMore && last ? makeCursor(last.received_at, last.id) : null,
  };
}

export function makeCursor(receivedAt: string, id: string): string {
  return `${receivedAt}|${id}`;
}

function splitCursor(cursor: string): [string, string] {
  const index = cursor.lastIndexOf("|");
  if (index === -1) return [cursor, ""];
  return [cursor.slice(0, index), cursor.slice(index + 1)];
}

export function deleteRequest(id: string): RequestSummary | null {
  const summary = getRequestSummary(id);
  if (!summary) return null;
  getDb().prepare("DELETE FROM requests WHERE id = ?").run(id);
  return summary;
}

export function clearEndpointRequests(endpointId: string): number {
  insertsSincePrune.delete(endpointId);
  return getDb().prepare("DELETE FROM requests WHERE endpoint_id = ?").run(endpointId).changes;
}

export function recordForwardOutcome(
  requestId: string,
  outcome: { status?: number; error?: string; durationMs: number },
): RequestSummary | null {
  getDb()
    .prepare(
      "UPDATE requests SET forward_status = ?, forward_error = ?, forward_duration_ms = ? WHERE id = ?",
    )
    .run(outcome.status ?? null, outcome.error ?? null, outcome.durationMs, requestId);

  return getRequestSummary(requestId);
}

export function countRequests(endpointId: string): number {
  const row = getDb()
    .prepare("SELECT COUNT(*) AS n FROM requests WHERE endpoint_id = ?")
    .get(endpointId) as { n: number };
  return row.n;
}
