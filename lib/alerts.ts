import { endpointErrorRate, lastRequestAt } from "./analytics";
import { schedule } from "./background";
import { getDb } from "./db";
import { env } from "./env";
import { newId } from "./ids";
import { errorMessage, log } from "./log";
import { deliver, getChannel, listChannels, type NotificationChannel } from "./notify/channels";
import { getEndpoint } from "./repo";
import { countSecurityEvents } from "./security-events";
import { getProject } from "./tenancy";

/**
 * Alerting.
 *
 * Four rule types, one evaluator. The design constraint that shapes everything
 * here is that an alerting system nobody trusts is worse than none: a broken
 * integration must produce one page, not one per failed request. Hence the
 * cooldown on every rule and the minimum sample size on rate-based ones.
 */

export type AlertType = "delivery_failure" | "error_rate" | "endpoint_down" | "security";
export type Severity = "info" | "warning" | "critical";

export interface AlertRule {
  id: string;
  projectId: string;
  endpointId: string | null;
  type: AlertType;
  threshold: number;
  windowMinutes: number;
  minSample: number;
  cooldownMinutes: number;
  channelIds: string[];
  isActive: boolean;
  lastFiredAt: string | null;
  createdAt: string;
}

interface RuleRow {
  id: string;
  project_id: string;
  endpoint_id: string | null;
  type: AlertType;
  threshold: number;
  window_minutes: number;
  min_sample: number;
  cooldown_minutes: number;
  channel_ids_json: string;
  is_active: number;
  last_fired_at: string | null;
  created_at: string;
}

function toRule(row: RuleRow): AlertRule {
  let channelIds: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.channel_ids_json);
    if (Array.isArray(parsed))
      channelIds = parsed.filter((id): id is string => typeof id === "string");
  } catch {
    channelIds = [];
  }

  return {
    id: row.id,
    projectId: row.project_id,
    endpointId: row.endpoint_id,
    type: row.type,
    threshold: row.threshold,
    windowMinutes: row.window_minutes,
    minSample: row.min_sample,
    cooldownMinutes: row.cooldown_minutes,
    channelIds,
    isActive: row.is_active === 1,
    lastFiredAt: row.last_fired_at,
    createdAt: row.created_at,
  };
}

/* ── Rule management ───────────────────────────────────────────────────── */

export function createRule(input: {
  projectId: string;
  endpointId?: string | null;
  type: AlertType;
  threshold?: number;
  windowMinutes?: number;
  minSample?: number;
  cooldownMinutes?: number;
  channelIds?: string[];
}): AlertRule {
  const rule: AlertRule = {
    id: newId("alr"),
    projectId: input.projectId,
    endpointId: input.endpointId ?? null,
    type: input.type,
    threshold: input.threshold ?? defaultThreshold(input.type),
    windowMinutes: input.windowMinutes ?? 15,
    minSample: input.minSample ?? 5,
    cooldownMinutes: input.cooldownMinutes ?? 30,
    channelIds: input.channelIds ?? [],
    isActive: true,
    lastFiredAt: null,
    createdAt: new Date().toISOString(),
  };

  getDb()
    .prepare(
      `INSERT INTO alert_rules (id, project_id, endpoint_id, type, threshold, window_minutes,
                                min_sample, cooldown_minutes, channel_ids_json, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    )
    .run(
      rule.id,
      rule.projectId,
      rule.endpointId,
      rule.type,
      rule.threshold,
      rule.windowMinutes,
      rule.minSample,
      rule.cooldownMinutes,
      JSON.stringify(rule.channelIds),
      rule.createdAt,
    );

  return rule;
}

function defaultThreshold(type: AlertType): number {
  switch (type) {
    case "error_rate":
      return 0.25; // a quarter of deliveries failing is worth knowing about
    case "endpoint_down":
      return 60; // minutes of silence
    case "security":
      return 5; // failed sign-ins within the window
    default:
      return 0;
  }
}

export function listRules(projectId: string): AlertRule[] {
  const rows = getDb()
    .prepare("SELECT * FROM alert_rules WHERE project_id = ? ORDER BY created_at DESC")
    .all(projectId) as RuleRow[];
  return rows.map(toRule);
}

export function getRule(id: string): AlertRule | null {
  const row = getDb().prepare("SELECT * FROM alert_rules WHERE id = ?").get(id) as
    RuleRow | undefined;
  return row ? toRule(row) : null;
}

export function updateRule(id: string, patch: Partial<AlertRule>): AlertRule | null {
  const existing = getRule(id);
  if (!existing) return null;

  const merged: AlertRule = {
    ...existing,
    ...patch,
    id: existing.id,
    projectId: existing.projectId,
  };

  getDb()
    .prepare(
      `UPDATE alert_rules SET endpoint_id = ?, threshold = ?, window_minutes = ?, min_sample = ?,
                              cooldown_minutes = ?, channel_ids_json = ?, is_active = ?
        WHERE id = ?`,
    )
    .run(
      merged.endpointId,
      merged.threshold,
      merged.windowMinutes,
      merged.minSample,
      merged.cooldownMinutes,
      JSON.stringify(merged.channelIds),
      merged.isActive ? 1 : 0,
      id,
    );

  return merged;
}

export function deleteRule(id: string): boolean {
  return getDb().prepare("DELETE FROM alert_rules WHERE id = ?").run(id).changes > 0;
}

/* ── Firing ────────────────────────────────────────────────────────────── */

export interface AlertEvent {
  id: string;
  ruleId: string | null;
  projectId: string;
  endpointId: string | null;
  type: string;
  severity: Severity;
  title: string;
  detail: Record<string, unknown>;
  createdAt: string;
}

/** True when the rule's cooldown has elapsed. */
export function isCoolingDown(rule: AlertRule, now = Date.now()): boolean {
  if (!rule.lastFiredAt) return false;
  return now - new Date(rule.lastFiredAt).getTime() < rule.cooldownMinutes * 60_000;
}

function markFired(ruleId: string): void {
  getDb()
    .prepare("UPDATE alert_rules SET last_fired_at = ? WHERE id = ?")
    .run(new Date().toISOString(), ruleId);
}

function resolveChannels(rule: AlertRule): NotificationChannel[] {
  // An empty channel list means "everything configured for this project", which
  // is what people expect when they add a rule before wiring up a channel.
  if (rule.channelIds.length === 0) return listChannels(rule.projectId);

  return rule.channelIds
    .map((id) => getChannel(id))
    .filter((channel): channel is NotificationChannel => channel !== null);
}

function recordEvent(event: Omit<AlertEvent, "id" | "createdAt">, delivery: unknown): AlertEvent {
  const stored: AlertEvent = { ...event, id: newId("ale"), createdAt: new Date().toISOString() };

  getDb()
    .prepare(
      `INSERT INTO alert_events (id, rule_id, project_id, endpoint_id, type, severity, title,
                                 detail_json, delivery_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      stored.id,
      stored.ruleId,
      stored.projectId,
      stored.endpointId,
      stored.type,
      stored.severity,
      stored.title,
      JSON.stringify(stored.detail),
      JSON.stringify(delivery),
      stored.createdAt,
    );

  return stored;
}

export function listAlertEvents(projectId: string, limit = 50): AlertEvent[] {
  const rows = getDb()
    .prepare("SELECT * FROM alert_events WHERE project_id = ? ORDER BY created_at DESC LIMIT ?")
    .all(projectId, Math.min(Math.max(limit, 1), 200)) as Array<{
    id: string;
    rule_id: string | null;
    project_id: string;
    endpoint_id: string | null;
    type: string;
    severity: Severity;
    title: string;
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
      ruleId: row.rule_id,
      projectId: row.project_id,
      endpointId: row.endpoint_id,
      type: row.type,
      severity: row.severity,
      title: row.title,
      detail,
      createdAt: row.created_at,
    };
  });
}

/** Fire a rule: record the event and deliver it, respecting the cooldown. */
export async function fire(
  rule: AlertRule,
  notification: {
    title: string;
    severity: Severity;
    lines: string[];
    detail?: Record<string, unknown>;
  },
): Promise<AlertEvent | null> {
  if (!rule.isActive || isCoolingDown(rule)) return null;

  markFired(rule.id);

  const link = env.APP_URL ? `${env.APP_URL}/analytics?projectId=${rule.projectId}` : undefined;
  const channels = resolveChannels(rule);

  let delivery: unknown = [];
  try {
    delivery = await deliver(channels, { ...notification, link });
  } catch (error) {
    log.warn("alert delivery failed wholesale", { ruleId: rule.id, error: errorMessage(error) });
  }

  const event = recordEvent(
    {
      ruleId: rule.id,
      projectId: rule.projectId,
      endpointId: rule.endpointId,
      type: rule.type,
      severity: notification.severity,
      title: notification.title,
      detail: notification.detail ?? {},
    },
    delivery,
  );

  log.info("alert fired", { ruleId: rule.id, type: rule.type, title: notification.title });
  return event;
}

/* ── Evaluation ────────────────────────────────────────────────────────── */

function rulesFor(projectId: string, type: AlertType, endpointId: string | null): AlertRule[] {
  return listRules(projectId).filter(
    (rule) =>
      rule.isActive &&
      rule.type === type &&
      (rule.endpointId === null || rule.endpointId === endpointId),
  );
}

/**
 * Evaluate the delivery-related rules after a forward attempt.
 *
 * Called from the forwarding path, off the capture response, so an alert can
 * never slow down or fail a webhook acknowledgement.
 */
export async function evaluateAfterForward(input: {
  endpointId: string;
  failed: boolean;
  status?: number;
  error?: string;
}): Promise<void> {
  const endpoint = getEndpoint(input.endpointId);
  if (!endpoint) return;

  const projectId = endpoint.projectId;

  if (input.failed) {
    for (const rule of rulesFor(projectId, "delivery_failure", input.endpointId)) {
      await fire(rule, {
        title: `Webhook delivery failed — ${endpoint.name}`,
        severity: "warning",
        lines: [
          `Endpoint: ${endpoint.name} (/h/${endpoint.slug})`,
          input.error ? `Error: ${input.error}` : `Target answered ${input.status}`,
          `Project: ${getProject(projectId)?.name ?? projectId}`,
        ],
        detail: { endpointId: input.endpointId, status: input.status, error: input.error },
      });
    }
  }

  for (const rule of rulesFor(projectId, "error_rate", input.endpointId)) {
    const { total, failed, rate } = endpointErrorRate(input.endpointId, rule.windowMinutes);

    // The minimum sample stops one failure out of two from paging anybody.
    if (rate === null || total < rule.minSample || rate < rule.threshold) continue;

    await fire(rule, {
      title: `High error rate — ${endpoint.name}`,
      severity: "critical",
      lines: [
        `${Math.round(rate * 100)}% of deliveries failed (${failed} of ${total}).`,
        `Window: last ${rule.windowMinutes} minutes.`,
        `Threshold: ${Math.round(rule.threshold * 100)}%.`,
        `Endpoint: ${endpoint.name} (/h/${endpoint.slug})`,
      ],
      detail: { endpointId: input.endpointId, total, failed, rate },
    });
  }
}

/**
 * Evaluate rules that depend on the passage of time rather than an event:
 * endpoints that have gone quiet, and bursts of security events.
 *
 * Downtime deliberately only applies to endpoints that have received something
 * before — a brand-new endpoint is not "down", it is simply unused, and alerting
 * on that would train people to ignore the channel.
 */
export async function evaluatePeriodic(projectId: string): Promise<void> {
  for (const rule of listRules(projectId)) {
    if (!rule.isActive) continue;

    if (rule.type === "endpoint_down") {
      const endpointIds = rule.endpointId
        ? [rule.endpointId]
        : (
            getDb().prepare("SELECT id FROM endpoints WHERE project_id = ?").all(projectId) as {
              id: string;
            }[]
          ).map((row) => row.id);

      for (const endpointId of endpointIds) {
        const last = lastRequestAt(endpointId);
        if (!last) continue;

        const quietMinutes = (Date.now() - new Date(last).getTime()) / 60_000;
        if (quietMinutes < rule.threshold) continue;

        const endpoint = getEndpoint(endpointId);
        await fire(rule, {
          title: `Endpoint has gone quiet — ${endpoint?.name ?? endpointId}`,
          severity: "warning",
          lines: [
            `No requests for ${Math.round(quietMinutes)} minutes.`,
            `Expected at least one every ${rule.threshold} minutes.`,
            `Last seen: ${last}`,
          ],
          detail: { endpointId, quietMinutes: Math.round(quietMinutes), lastSeen: last },
        });
      }
    }

    if (rule.type === "security") {
      const since = new Date(Date.now() - rule.windowMinutes * 60_000).toISOString();
      const count = countSecurityEvents(since, "warning");
      if (count < rule.threshold) continue;

      await fire(rule, {
        title: "Unusual security activity",
        severity: "critical",
        lines: [
          `${count} security warnings in the last ${rule.windowMinutes} minutes.`,
          `Threshold: ${rule.threshold}.`,
          "Check failed sign-ins and rejected API keys.",
        ],
        detail: { count, windowMinutes: rule.windowMinutes },
      });
    }
  }
}

/** Fire-and-forget wrapper for the forwarding path. */
export function scheduleForwardEvaluation(input: {
  endpointId: string;
  failed: boolean;
  status?: number;
  error?: string;
}): void {
  schedule(() => evaluateAfterForward(input));
}
