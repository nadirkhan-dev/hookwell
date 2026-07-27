import { getDb } from "./db";
import { newId } from "./ids";
import { log } from "./log";

/**
 * Security audit trail.
 *
 * Records the events an operator needs to answer "was anything odd happening?" —
 * failed sign-ins, rejected API keys, blocked SSRF targets, role changes. These
 * feed the security alert rule as well as the dashboard.
 *
 * As everywhere else in Hookwell, the detail payload must never contain a secret,
 * a captured body, or a request header.
 */

export type SecuritySeverity = "info" | "warning" | "critical";

export interface SecurityEvent {
  id: string;
  orgId: string | null;
  userId: string | null;
  type: string;
  severity: SecuritySeverity;
  ip: string | null;
  detail: Record<string, unknown>;
  createdAt: string;
}

export function recordSecurityEvent(input: {
  type: string;
  severity: SecuritySeverity;
  orgId?: string | null;
  userId?: string | null;
  ip?: string | null;
  detail?: Record<string, unknown>;
}): SecurityEvent | null {
  const event: SecurityEvent = {
    id: newId("sec"),
    orgId: input.orgId ?? null,
    userId: input.userId ?? null,
    type: input.type,
    severity: input.severity,
    ip: input.ip ?? null,
    detail: input.detail ?? {},
    createdAt: new Date().toISOString(),
  };

  try {
    getDb()
      .prepare(
        `INSERT INTO security_events (id, org_id, user_id, type, severity, ip, detail_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.id,
        event.orgId,
        event.userId,
        event.type,
        event.severity,
        event.ip,
        JSON.stringify(event.detail),
        event.createdAt,
      );
  } catch (error) {
    // Auditing must never break the request it is auditing.
    log.warn("could not record security event", {
      type: input.type,
      error: error instanceof Error ? error.message : "unknown error",
    });
    return null;
  }

  return event;
}

export function listSecurityEvents(options: {
  orgId?: string | null;
  limit?: number;
  sinceIso?: string;
}): SecurityEvent[] {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const conditions: string[] = [];
  const params: (string | number)[] = [];

  if (options.orgId) {
    conditions.push("(org_id = ? OR org_id IS NULL)");
    params.push(options.orgId);
  }
  if (options.sinceIso) {
    conditions.push("created_at >= ?");
    params.push(options.sinceIso);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  params.push(limit);

  const rows = getDb()
    .prepare(`SELECT * FROM security_events ${where} ORDER BY created_at DESC LIMIT ?`)
    .all(...params) as Array<{
    id: string;
    org_id: string | null;
    user_id: string | null;
    type: string;
    severity: SecuritySeverity;
    ip: string | null;
    detail_json: string;
    created_at: string;
  }>;

  return rows.map((row) => {
    let detail: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(row.detail_json);
      if (parsed && typeof parsed === "object") detail = parsed as Record<string, unknown>;
    } catch {
      detail = {};
    }
    return {
      id: row.id,
      orgId: row.org_id,
      userId: row.user_id,
      type: row.type,
      severity: row.severity,
      ip: row.ip,
      detail,
      createdAt: row.created_at,
    };
  });
}

export function countSecurityEvents(sinceIso: string, severity?: SecuritySeverity): number {
  const row = severity
    ? (getDb()
        .prepare("SELECT COUNT(*) AS n FROM security_events WHERE created_at >= ? AND severity = ?")
        .get(sinceIso, severity) as { n: number })
    : (getDb()
        .prepare("SELECT COUNT(*) AS n FROM security_events WHERE created_at >= ?")
        .get(sinceIso) as { n: number });
  return row.n;
}
