import { getDb } from "./db";

/**
 * Webhook analytics.
 *
 * Aggregates are computed with SQL over the `requests` table rather than kept in
 * a separate metrics store. Retention already bounds that table, so the input to
 * every query here is bounded too, and there is no second system that can drift
 * out of agreement with the requests people are looking at.
 *
 * The honest limitation, documented rather than hidden: analytics can only see
 * what retention has kept. Raising `MAX_REQUESTS_PER_ENDPOINT` lengthens the
 * horizon; a rolled-up daily table for long histories is future work.
 */

export type Window = "1h" | "24h" | "7d" | "30d";

const WINDOW_MS: Record<Window, number> = {
  "1h": 3_600_000,
  "24h": 86_400_000,
  "7d": 7 * 86_400_000,
  "30d": 30 * 86_400_000,
};

/** Bucket width chosen so every window yields a readable number of points. */
const BUCKET: Record<Window, { seconds: number; label: string }> = {
  "1h": { seconds: 300, label: "5 minutes" },
  "24h": { seconds: 3600, label: "hour" },
  "7d": { seconds: 21_600, label: "6 hours" },
  "30d": { seconds: 86_400, label: "day" },
};

export function isWindow(value: unknown): value is Window {
  return typeof value === "string" && value in WINDOW_MS;
}

export function windowStart(window: Window, now = Date.now()): string {
  return new Date(now - WINDOW_MS[window]).toISOString();
}

export interface AnalyticsSummary {
  totalRequests: number;
  forwardedRequests: number;
  successfulForwards: number;
  failedForwards: number;
  successRate: number | null;
  errorRate: number | null;
  avgForwardMs: number | null;
  p95ForwardMs: number | null;
  avgBodyBytes: number | null;
  truncatedRequests: number;
  activeEndpoints: number;
}

/**
 * Headline numbers for a project.
 *
 * "Success" means a forward attempt that came back 2xx or 3xx. Requests that were
 * merely captured have no delivery outcome and are excluded from the rate — a
 * project with no forwarding configured should read as "no data", not "100%
 * failure".
 */
export function summary(projectId: string, window: Window): AnalyticsSummary {
  const since = windowStart(window);

  const row = getDb()
    .prepare(
      `SELECT
         COUNT(*)                                                        AS total,
         SUM(CASE WHEN r.forward_status IS NOT NULL
                    OR r.forward_error IS NOT NULL THEN 1 ELSE 0 END)    AS forwarded,
         SUM(CASE WHEN r.forward_status BETWEEN 200 AND 399 THEN 1 ELSE 0 END) AS succeeded,
         SUM(CASE WHEN r.forward_error IS NOT NULL
                    OR (r.forward_status IS NOT NULL AND r.forward_status >= 400)
                  THEN 1 ELSE 0 END)                                     AS failed,
         AVG(r.forward_duration_ms)                                      AS avg_ms,
         AVG(r.size_bytes)                                               AS avg_bytes,
         SUM(r.body_truncated)                                           AS truncated,
         COUNT(DISTINCT r.endpoint_id)                                   AS active_endpoints
       FROM requests r
       JOIN endpoints e ON e.id = r.endpoint_id
      WHERE e.project_id = ? AND r.received_at >= ?`,
    )
    .get(projectId, since) as {
    total: number;
    forwarded: number | null;
    succeeded: number | null;
    failed: number | null;
    avg_ms: number | null;
    avg_bytes: number | null;
    truncated: number | null;
    active_endpoints: number;
  };

  const forwarded = row.forwarded ?? 0;
  const succeeded = row.succeeded ?? 0;
  const failed = row.failed ?? 0;

  return {
    totalRequests: row.total,
    forwardedRequests: forwarded,
    successfulForwards: succeeded,
    failedForwards: failed,
    successRate: forwarded > 0 ? succeeded / forwarded : null,
    errorRate: forwarded > 0 ? failed / forwarded : null,
    avgForwardMs: row.avg_ms === null ? null : Math.round(row.avg_ms),
    p95ForwardMs: percentileForwardMs(projectId, since, 0.95),
    avgBodyBytes: row.avg_bytes === null ? null : Math.round(row.avg_bytes),
    truncatedRequests: row.truncated ?? 0,
    activeEndpoints: row.active_endpoints,
  };
}

/**
 * SQLite has no percentile function, so this takes the nth row by offset — exact
 * for the bounded row counts retention allows, and cheaper than sorting in JS.
 */
function percentileForwardMs(projectId: string, since: string, quantile: number): number | null {
  const db = getDb();
  const count = (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM requests r JOIN endpoints e ON e.id = r.endpoint_id
          WHERE e.project_id = ? AND r.received_at >= ? AND r.forward_duration_ms IS NOT NULL`,
      )
      .get(projectId, since) as { n: number }
  ).n;

  if (count === 0) return null;

  const offset = Math.min(count - 1, Math.max(0, Math.ceil(count * quantile) - 1));
  const row = db
    .prepare(
      `SELECT r.forward_duration_ms AS ms FROM requests r JOIN endpoints e ON e.id = r.endpoint_id
        WHERE e.project_id = ? AND r.received_at >= ? AND r.forward_duration_ms IS NOT NULL
        ORDER BY r.forward_duration_ms ASC LIMIT 1 OFFSET ?`,
    )
    .get(projectId, since, offset) as { ms: number } | undefined;

  return row?.ms ?? null;
}

export interface VolumePoint {
  bucket: string;
  total: number;
  failed: number;
}

/**
 * Request volume over time.
 *
 * Empty buckets are filled in rather than skipped: a chart that silently omits
 * the hours when nothing arrived hides exactly the outage you are looking for.
 */
export function volume(projectId: string, window: Window, now = Date.now()): VolumePoint[] {
  const { seconds } = BUCKET[window];
  const since = windowStart(window, now);

  const rows = getDb()
    .prepare(
      `SELECT
         CAST(strftime('%s', r.received_at) / ? AS INTEGER) * ? AS bucket_epoch,
         COUNT(*) AS total,
         SUM(CASE WHEN r.forward_error IS NOT NULL
                    OR (r.forward_status IS NOT NULL AND r.forward_status >= 400)
                  THEN 1 ELSE 0 END) AS failed
       FROM requests r
       JOIN endpoints e ON e.id = r.endpoint_id
      WHERE e.project_id = ? AND r.received_at >= ?
      GROUP BY bucket_epoch
      ORDER BY bucket_epoch ASC`,
    )
    .all(seconds, seconds, projectId, since) as Array<{
    bucket_epoch: number;
    total: number;
    failed: number | null;
  }>;

  const found = new Map(rows.map((row) => [row.bucket_epoch, row]));
  const points: VolumePoint[] = [];

  const startEpoch = Math.floor(new Date(since).getTime() / 1000 / seconds) * seconds;
  const endEpoch = Math.floor(now / 1000 / seconds) * seconds;

  for (let epoch = startEpoch; epoch <= endEpoch; epoch += seconds) {
    const row = found.get(epoch);
    points.push({
      bucket: new Date(epoch * 1000).toISOString(),
      total: row?.total ?? 0,
      failed: row?.failed ?? 0,
    });
  }

  return points;
}

export interface EndpointStat {
  endpointId: string;
  name: string;
  slug: string;
  total: number;
  failed: number;
  errorRate: number | null;
  avgForwardMs: number | null;
  lastReceivedAt: string | null;
}

export function topEndpoints(projectId: string, window: Window, limit = 10): EndpointStat[] {
  const rows = getDb()
    .prepare(
      `SELECT e.id, e.name, e.slug,
              COUNT(r.id) AS total,
              SUM(CASE WHEN r.forward_error IS NOT NULL
                         OR (r.forward_status IS NOT NULL AND r.forward_status >= 400)
                       THEN 1 ELSE 0 END) AS failed,
              SUM(CASE WHEN r.forward_status IS NOT NULL
                         OR r.forward_error IS NOT NULL THEN 1 ELSE 0 END) AS forwarded,
              AVG(r.forward_duration_ms) AS avg_ms,
              MAX(r.received_at) AS last_received_at
         FROM endpoints e
         LEFT JOIN requests r ON r.endpoint_id = e.id AND r.received_at >= ?
        WHERE e.project_id = ?
        GROUP BY e.id
        ORDER BY total DESC, e.created_at DESC
        LIMIT ?`,
    )
    .all(windowStart(window), projectId, Math.min(Math.max(limit, 1), 50)) as Array<{
    id: string;
    name: string;
    slug: string;
    total: number;
    failed: number | null;
    forwarded: number | null;
    avg_ms: number | null;
    last_received_at: string | null;
  }>;

  return rows.map((row) => ({
    endpointId: row.id,
    name: row.name,
    slug: row.slug,
    total: row.total,
    failed: row.failed ?? 0,
    errorRate: (row.forwarded ?? 0) > 0 ? (row.failed ?? 0) / (row.forwarded ?? 1) : null,
    avgForwardMs: row.avg_ms === null ? null : Math.round(row.avg_ms),
    lastReceivedAt: row.last_received_at,
  }));
}

export interface ErrorGroup {
  reason: string;
  count: number;
  lastSeenAt: string;
  endpointName: string | null;
}

/**
 * Failures grouped by cause.
 *
 * Transport errors are grouped by their message and HTTP failures by status, so
 * "connection refused ×340" reads as one problem instead of 340 rows.
 */
export function errorBreakdown(projectId: string, window: Window, limit = 10): ErrorGroup[] {
  const rows = getDb()
    .prepare(
      `SELECT
         COALESCE(r.forward_error, 'HTTP ' || r.forward_status) AS reason,
         COUNT(*) AS count,
         MAX(r.received_at) AS last_seen,
         MAX(e.name) AS endpoint_name
       FROM requests r
       JOIN endpoints e ON e.id = r.endpoint_id
      WHERE e.project_id = ?
        AND r.received_at >= ?
        AND (r.forward_error IS NOT NULL OR r.forward_status >= 400)
      GROUP BY reason
      ORDER BY count DESC
      LIMIT ?`,
    )
    .all(projectId, windowStart(window), Math.min(Math.max(limit, 1), 50)) as Array<{
    reason: string;
    count: number;
    last_seen: string;
    endpoint_name: string | null;
  }>;

  return rows.map((row) => ({
    reason: row.reason,
    count: row.count,
    lastSeenAt: row.last_seen,
    endpointName: row.endpoint_name,
  }));
}

export interface MethodStat {
  method: string;
  count: number;
}

export function methodBreakdown(projectId: string, window: Window): MethodStat[] {
  return getDb()
    .prepare(
      `SELECT r.method, COUNT(*) AS count
         FROM requests r JOIN endpoints e ON e.id = r.endpoint_id
        WHERE e.project_id = ? AND r.received_at >= ?
        GROUP BY r.method ORDER BY count DESC`,
    )
    .all(projectId, windowStart(window)) as MethodStat[];
}

export interface AnalyticsReport {
  window: Window;
  bucketLabel: string;
  generatedAt: string;
  summary: AnalyticsSummary;
  volume: VolumePoint[];
  topEndpoints: EndpointStat[];
  errors: ErrorGroup[];
  methods: MethodStat[];
}

export function report(projectId: string, window: Window): AnalyticsReport {
  return {
    window,
    bucketLabel: BUCKET[window].label,
    generatedAt: new Date().toISOString(),
    summary: summary(projectId, window),
    volume: volume(projectId, window),
    topEndpoints: topEndpoints(projectId, window),
    errors: errorBreakdown(projectId, window),
    methods: methodBreakdown(projectId, window),
  };
}

/** Failure ratio over a window for one endpoint, used by the error-rate alert. */
export function endpointErrorRate(
  endpointId: string,
  windowMinutes: number,
): { total: number; failed: number; rate: number | null } {
  const since = new Date(Date.now() - windowMinutes * 60_000).toISOString();

  const row = getDb()
    .prepare(
      `SELECT
         SUM(CASE WHEN forward_status IS NOT NULL OR forward_error IS NOT NULL THEN 1 ELSE 0 END) AS total,
         SUM(CASE WHEN forward_error IS NOT NULL
                    OR (forward_status IS NOT NULL AND forward_status >= 400)
                  THEN 1 ELSE 0 END) AS failed
       FROM requests
      WHERE endpoint_id = ? AND received_at >= ?`,
    )
    .get(endpointId, since) as { total: number | null; failed: number | null };

  const total = row.total ?? 0;
  const failed = row.failed ?? 0;
  return { total, failed, rate: total > 0 ? failed / total : null };
}

/** When an endpoint last received anything, for the downtime alert. */
export function lastRequestAt(endpointId: string): string | null {
  const row = getDb()
    .prepare("SELECT MAX(received_at) AS last FROM requests WHERE endpoint_id = ?")
    .get(endpointId) as { last: string | null };
  return row.last;
}
