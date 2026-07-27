import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  endpointErrorRate,
  errorBreakdown,
  methodBreakdown,
  report,
  summary,
  topEndpoints,
  volume,
} from "@/lib/analytics";
import {
  createRule,
  evaluateAfterForward,
  evaluatePeriodic,
  fire,
  isCoolingDown,
  listAlertEvents,
  listRules,
  updateRule,
} from "@/lib/alerts";
import { getDb } from "@/lib/db";
import { createChannel, deliver, listChannels } from "@/lib/notify/channels";
import { createEndpoint, insertRequest, recordForwardOutcome } from "@/lib/repo";
import { randomBytes } from "node:crypto";
import { createProject } from "@/lib/tenancy";
import { seedTenant } from "../helpers";
import type { Project } from "@/lib/tenancy";
import type { Endpoint } from "@/lib/types";

const { org } = seedTenant({ name: "Analytics" });

/**
 * A fresh project per test.
 *
 * Analytics aggregates over a whole project, so sharing one between tests would
 * let each test's fixtures leak into the next one's totals.
 */
let project: Project;
let endpoint: Endpoint;

beforeEach(() => {
  project = createProject(org.id, `analytics-${randomBytes(4).toString("hex")}`);
  endpoint = createEndpoint(project.id, "primary");
});

/**
 * Insert a request at a chosen time with a chosen delivery outcome.
 *
 * Analytics is a time-series question, so the tests need control over
 * `received_at` rather than "now" for every row.
 */
function record(options: {
  endpointId?: string;
  method?: string;
  minutesAgo?: number;
  status?: number | null;
  error?: string | null;
  durationMs?: number;
}) {
  const summaryRow = insertRequest({
    endpointId: options.endpointId ?? endpoint.id,
    method: options.method ?? "POST",
    path: `/h/${endpoint.slug}`,
    query: "",
    headers: [["content-type", "application/json"]],
    body: '{"ok":true}',
    bodyEncoding: "utf8",
    bodyTruncated: false,
    contentType: "application/json",
    sizeBytes: 11,
    ip: null,
  });

  if (options.minutesAgo !== undefined) {
    getDb()
      .prepare("UPDATE requests SET received_at = ? WHERE id = ?")
      .run(new Date(Date.now() - options.minutesAgo * 60_000).toISOString(), summaryRow.id);
  }

  if (options.status !== undefined || options.error !== undefined) {
    recordForwardOutcome(summaryRow.id, {
      status: options.status ?? undefined,
      error: options.error ?? undefined,
      durationMs: options.durationMs ?? 50,
    });
  }

  return summaryRow;
}

describe("analytics — summary", () => {
  it("counts captures and delivery outcomes separately", () => {
    record({ status: 200 });
    record({ status: 200 });
    record({ status: 500 });
    record({}); // captured but never forwarded

    const result = summary(project.id, "24h");

    expect(result.totalRequests).toBe(4);
    expect(result.forwardedRequests).toBe(3);
    expect(result.successfulForwards).toBe(2);
    expect(result.failedForwards).toBe(1);
  });

  it("reports no rate at all when nothing has been forwarded", () => {
    // A project without forwarding configured should read as "no data", not as
    // a 100% failure rate.
    record({});
    record({});

    const result = summary(project.id, "24h");
    expect(result.totalRequests).toBe(2);
    expect(result.successRate).toBeNull();
    expect(result.errorRate).toBeNull();
  });

  it("counts a transport failure as a failure, not a missing outcome", () => {
    record({ error: "connection refused" });
    record({ status: 200 });

    const result = summary(project.id, "24h");
    expect(result.failedForwards).toBe(1);
    expect(result.errorRate).toBeCloseTo(0.5);
  });

  it("treats 3xx as a successful delivery", () => {
    record({ status: 301 });
    const result = summary(project.id, "24h");
    expect(result.successfulForwards).toBe(1);
    expect(result.failedForwards).toBe(0);
  });

  it("computes average and p95 latency", () => {
    for (const ms of [10, 20, 30, 40, 1000]) record({ status: 200, durationMs: ms });

    const result = summary(project.id, "24h");
    expect(result.avgForwardMs).toBe(220);
    expect(result.p95ForwardMs).toBe(1000);
  });

  it("respects the requested window", () => {
    record({ minutesAgo: 5 });
    record({ minutesAgo: 120 });
    record({ minutesAgo: 60 * 40 });

    expect(summary(project.id, "1h").totalRequests).toBe(1);
    expect(summary(project.id, "24h").totalRequests).toBe(2);
    expect(summary(project.id, "7d").totalRequests).toBe(3);
  });

  it("counts distinct endpoints that saw traffic", () => {
    const second = createEndpoint(project.id, "second");
    record({});
    record({ endpointId: second.id });
    record({ endpointId: second.id });

    expect(summary(project.id, "24h").activeEndpoints).toBe(2);
  });

  it("does not include another project's traffic", () => {
    const other = seedTenant({ name: "Other analytics" });
    const otherEndpoint = createEndpoint(other.project.id, "theirs");
    record({ endpointId: otherEndpoint.id });
    record({});

    expect(summary(project.id, "24h").totalRequests).toBe(1);
    expect(summary(other.project.id, "24h").totalRequests).toBe(1);
  });
});

describe("analytics — volume", () => {
  it("fills in buckets where nothing arrived", () => {
    // A chart that silently skips the quiet hours hides the outage you are
    // looking for, so empty buckets are zeroes rather than gaps.
    record({ minutesAgo: 5 });
    record({ minutesAgo: 200 });

    const points = volume(project.id, "24h");

    expect(points.length).toBeGreaterThan(20);
    expect(points.some((point) => point.total === 0)).toBe(true);
    expect(points.reduce((sum, point) => sum + point.total, 0)).toBe(2);
  });

  it("returns buckets in chronological order", () => {
    record({ minutesAgo: 10 });
    const points = volume(project.id, "24h");
    const timestamps = points.map((point) => Date.parse(point.bucket));
    expect(timestamps).toEqual([...timestamps].sort((a, b) => a - b));
  });

  it("separates failures from the total", () => {
    record({ minutesAgo: 2, status: 200 });
    record({ minutesAgo: 2, status: 500 });
    record({ minutesAgo: 2, error: "timeout" });

    const points = volume(project.id, "1h");
    expect(points.reduce((sum, point) => sum + point.total, 0)).toBe(3);
    expect(points.reduce((sum, point) => sum + point.failed, 0)).toBe(2);
  });
});

describe("analytics — breakdowns", () => {
  it("ranks endpoints by traffic and includes quiet ones", () => {
    const quiet = createEndpoint(project.id, "quiet endpoint");
    record({});
    record({});
    record({});
    void quiet;

    const stats = topEndpoints(project.id, "24h");
    expect(stats[0]?.total).toBe(3);
    expect(stats.some((stat) => stat.name === "quiet endpoint" && stat.total === 0)).toBe(true);
  });

  it("groups failures by cause so one problem reads as one row", () => {
    for (let i = 0; i < 5; i += 1) record({ error: "connection refused" });
    record({ status: 500 });

    const groups = errorBreakdown(project.id, "24h");
    const refused = groups.find((group) => group.reason === "connection refused");

    expect(refused?.count).toBe(5);
    expect(groups.find((group) => group.reason === "HTTP 500")?.count).toBe(1);
  });

  it("counts requests by method", () => {
    record({ method: "POST" });
    record({ method: "POST" });
    record({ method: "GET" });

    const methods = methodBreakdown(project.id, "24h");
    expect(methods[0]).toEqual({ method: "POST", count: 2 });
  });

  it("assembles a complete report", () => {
    record({ status: 200 });
    const result = report(project.id, "24h");

    expect(result.window).toBe("24h");
    expect(result.summary.totalRequests).toBe(1);
    expect(Array.isArray(result.volume)).toBe(true);
    expect(Array.isArray(result.topEndpoints)).toBe(true);
    expect(result.bucketLabel).toBe("hour");
  });
});

describe("alerts — rules and cooldown", () => {
  it("creates a rule with sensible defaults for its type", () => {
    const rule = createRule({ projectId: project.id, type: "error_rate" });
    expect(rule.threshold).toBe(0.25);
    expect(rule.isActive).toBe(true);
    expect(rule.lastFiredAt).toBeNull();
  });

  it("holds fire during the cooldown", async () => {
    const rule = createRule({
      projectId: project.id,
      type: "delivery_failure",
      cooldownMinutes: 30,
    });

    const first = await fire(rule, { title: "first", severity: "warning", lines: [] });
    expect(first).not.toBeNull();

    // A broken integration should page once, not once per failed request.
    const reloaded = listRules(project.id).find((item) => item.id === rule.id)!;
    expect(isCoolingDown(reloaded)).toBe(true);

    const second = await fire(reloaded, { title: "second", severity: "warning", lines: [] });
    expect(second).toBeNull();
    expect(listAlertEvents(project.id).filter((e) => e.title === "second")).toHaveLength(0);
  });

  it("fires again once the cooldown has elapsed", async () => {
    const rule = createRule({
      projectId: project.id,
      type: "delivery_failure",
      cooldownMinutes: 30,
    });
    await fire(rule, { title: "first", severity: "warning", lines: [] });

    getDb()
      .prepare("UPDATE alert_rules SET last_fired_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 31 * 60_000).toISOString(), rule.id);

    const reloaded = listRules(project.id).find((item) => item.id === rule.id)!;
    expect(isCoolingDown(reloaded)).toBe(false);
    expect(await fire(reloaded, { title: "later", severity: "warning", lines: [] })).not.toBeNull();
  });

  it("does not fire a disabled rule", async () => {
    const rule = createRule({ projectId: project.id, type: "delivery_failure" });
    updateRule(rule.id, { isActive: false });

    const reloaded = listRules(project.id).find((item) => item.id === rule.id)!;
    expect(await fire(reloaded, { title: "muted", severity: "warning", lines: [] })).toBeNull();
  });
});

describe("alerts — evaluation", () => {
  it("fires on a failed delivery", async () => {
    createRule({ projectId: project.id, type: "delivery_failure" });

    await evaluateAfterForward({
      endpointId: endpoint.id,
      failed: true,
      error: "connection refused",
    });

    const events = listAlertEvents(project.id);
    expect(events[0]?.type).toBe("delivery_failure");
    expect(events[0]?.title).toContain(endpoint.name);
  });

  it("stays silent on a successful delivery", async () => {
    createRule({ projectId: project.id, type: "delivery_failure" });
    await evaluateAfterForward({ endpointId: endpoint.id, failed: false, status: 200 });
    expect(listAlertEvents(project.id)).toHaveLength(0);
  });

  it("requires a minimum sample before calling an error rate high", async () => {
    createRule({
      projectId: project.id,
      type: "error_rate",
      threshold: 0.5,
      minSample: 5,
      windowMinutes: 60,
    });

    // One failure out of two is 50%, but two requests is not evidence.
    record({ status: 200 });
    record({ error: "boom" });

    await evaluateAfterForward({ endpointId: endpoint.id, failed: true, error: "boom" });
    expect(listAlertEvents(project.id)).toHaveLength(0);

    for (let i = 0; i < 6; i += 1) record({ error: "boom" });
    await evaluateAfterForward({ endpointId: endpoint.id, failed: true, error: "boom" });

    const events = listAlertEvents(project.id);
    expect(events.some((event) => event.type === "error_rate")).toBe(true);
  });

  it("computes the error rate over the requested window only", () => {
    record({ minutesAgo: 5, error: "recent" });
    record({ minutesAgo: 5, status: 200 });
    record({ minutesAgo: 300, error: "old" });
    record({ minutesAgo: 300, error: "old" });

    const recent = endpointErrorRate(endpoint.id, 60);
    expect(recent.total).toBe(2);
    expect(recent.rate).toBeCloseTo(0.5);

    const everything = endpointErrorRate(endpoint.id, 60 * 24);
    expect(everything.total).toBe(4);
    expect(everything.rate).toBeCloseTo(0.75);
  });

  it("alerts when a busy endpoint goes quiet", async () => {
    createRule({ projectId: project.id, type: "endpoint_down", threshold: 30 });
    record({ minutesAgo: 90 });

    await evaluatePeriodic(project.id);

    const events = listAlertEvents(project.id);
    expect(events.some((event) => event.type === "endpoint_down")).toBe(true);
  });

  it("does not call a brand-new endpoint 'down'", async () => {
    // An endpoint that has never received anything is unused, not broken.
    // Alerting on it teaches people to ignore the channel.
    createRule({ projectId: project.id, type: "endpoint_down", threshold: 30 });
    await evaluatePeriodic(project.id);
    expect(listAlertEvents(project.id)).toHaveLength(0);
  });

  it("stays quiet while an endpoint is still receiving traffic", async () => {
    createRule({ projectId: project.id, type: "endpoint_down", threshold: 60 });
    record({ minutesAgo: 2 });

    await evaluatePeriodic(project.id);
    expect(listAlertEvents(project.id)).toHaveLength(0);
  });

  it("only evaluates rules belonging to the project", async () => {
    const other = seedTenant({ name: "Other alerts" });
    createRule({ projectId: other.project.id, type: "delivery_failure" });

    await evaluateAfterForward({ endpointId: endpoint.id, failed: true, error: "boom" });

    expect(listAlertEvents(other.project.id)).toHaveLength(0);
  });
});

describe("notification channels", () => {
  let sink: Server;
  let sinkUrl: string;
  const received: string[] = [];

  beforeEach(async () => {
    received.length = 0;
    sink = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        received.push(Buffer.concat(chunks).toString());
        response.writeHead(200).end("ok");
      });
    });
    await new Promise<void>((resolve) => sink.listen(0, "127.0.0.1", resolve));
    sinkUrl = `http://127.0.0.1:${(sink.address() as AddressInfo).port}/hook`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => sink.close(() => resolve()));
  });

  it("delivers to a Slack webhook", async () => {
    const channel = createChannel({
      orgId: org.id,
      projectId: project.id,
      type: "slack",
      name: "engineering",
      config: { webhookUrl: sinkUrl },
    });

    const results = await deliver([channel], {
      title: "Delivery failed",
      severity: "critical",
      lines: ["Endpoint: checkout", "Error: connection refused"],
    });

    expect(results[0]?.ok).toBe(true);
    expect(received).toHaveLength(1);

    const payload = JSON.parse(received[0]!) as { text: string };
    expect(payload.text).toContain("Delivery failed");
    expect(payload.text).toContain("connection refused");
  });

  it("reports a failure without throwing when the channel is broken", async () => {
    const channel = createChannel({
      orgId: org.id,
      projectId: project.id,
      type: "slack",
      name: "broken",
      config: { webhookUrl: "http://127.0.0.1:1/nothing-here" },
    });

    const results = await deliver([channel], { title: "x", severity: "info", lines: [] });
    expect(results[0]?.ok).toBe(false);
    expect(results[0]?.error).toBeTruthy();
  });

  it("keeps delivering after one channel fails", async () => {
    // A broken Slack webhook must not swallow the email that was the real page.
    const broken = createChannel({
      orgId: org.id,
      projectId: project.id,
      type: "slack",
      name: "broken",
      config: { webhookUrl: "http://127.0.0.1:1/nope" },
    });
    const working = createChannel({
      orgId: org.id,
      projectId: project.id,
      type: "slack",
      name: "working",
      config: { webhookUrl: sinkUrl },
    });

    const results = await deliver([broken, working], {
      title: "both",
      severity: "warning",
      lines: [],
    });

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(received).toHaveLength(1);
  });

  it("skips a channel that has been switched off", async () => {
    const channel = createChannel({
      orgId: org.id,
      projectId: project.id,
      type: "slack",
      name: "muted",
      config: { webhookUrl: sinkUrl },
    });

    const results = await deliver([{ ...channel, isActive: false }], {
      title: "x",
      severity: "info",
      lines: [],
    });

    expect(results).toHaveLength(0);
    expect(received).toHaveLength(0);
  });

  it("shows organisation-wide channels to every project in the org", () => {
    createChannel({
      orgId: org.id,
      projectId: null,
      type: "slack",
      name: "org wide",
      config: { webhookUrl: sinkUrl },
    });

    expect(listChannels(project.id).some((channel) => channel.name === "org wide")).toBe(true);
  });

  it("does not show another organisation's channels", () => {
    const other = seedTenant({ name: "Other channels" });
    createChannel({
      orgId: other.org.id,
      projectId: other.project.id,
      type: "slack",
      name: "theirs",
      config: { webhookUrl: sinkUrl },
    });

    expect(listChannels(project.id).some((channel) => channel.name === "theirs")).toBe(false);
  });
});
