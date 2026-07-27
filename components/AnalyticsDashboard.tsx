"use client";

import { useEffect, useMemo, useState } from "react";
import { EmptyState } from "./ui/EmptyState";
import { ErrorNote } from "./ui/ErrorNote";
import { MethodChip } from "./ui/MethodChip";
import { Skeleton } from "./ui/Skeleton";
import { formatRelative } from "@/lib/format";
import type { AnalyticsReport, Window } from "@/lib/analytics";

/**
 * The analytics dashboard.
 *
 * Charts are drawn as SVG by hand rather than pulled from a charting library,
 * consistent with owning the UI primitives (docs/DECISIONS.md D3). Two small
 * charts do not justify ~100 kB of dependency, and hand-drawn ones inherit the
 * theme tokens instead of being restyled on top of someone else's defaults.
 */

const WINDOWS: Array<{ value: Window; label: string }> = [
  { value: "1h", label: "1 hour" },
  { value: "24h", label: "24 hours" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
];

export function AnalyticsDashboard({ projectId }: { projectId: string }) {
  const [window, setWindow] = useState<Window>("24h");
  const [data, setData] = useState<AnalyticsReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);

    fetch(`/api/analytics?projectId=${projectId}&window=${window}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Could not load analytics for this project.");
        setData(await response.json());
        setError(null);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : "Could not load analytics.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [projectId, window]);

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-8">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium text-strong">Analytics</h1>
          <p className="mt-1 text-sm text-muted">
            What arrived, what was delivered, and what went wrong.
          </p>
        </div>

        <div
          role="group"
          aria-label="Time window"
          className="flex rounded-md border border-line surface-panel p-0.5"
        >
          {WINDOWS.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => setWindow(option.value)}
              aria-pressed={window === option.value}
              className={`rounded px-2.5 py-1 font-mono text-[11px] transition-colors ${
                window === option.value
                  ? "bg-[var(--color-signal-500)] text-ink-950"
                  : "text-muted hover:text-strong"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </header>

      <ErrorNote>{error}</ErrorNote>

      {loading && !data ? (
        <div className="flex flex-col gap-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[0, 1, 2, 3].map((index) => (
              <Skeleton key={index} className="h-24" />
            ))}
          </div>
          <Skeleton className="h-56" />
        </div>
      ) : data ? (
        <Report data={data} />
      ) : null}
    </div>
  );
}

function Report({ data }: { data: AnalyticsReport }) {
  const { summary } = data;

  if (summary.totalRequests === 0) {
    return (
      <EmptyState
        title="No traffic in this window"
        description="Send something to one of this project's capture URLs, or widen the time window."
      />
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Requests" value={summary.totalRequests.toLocaleString()} />
        <Stat
          label="Success rate"
          value={summary.successRate === null ? "—" : `${Math.round(summary.successRate * 100)}%`}
          hint={
            summary.successRate === null
              ? "No forwarding configured"
              : `${summary.successfulForwards} of ${summary.forwardedRequests} delivered`
          }
          tone={
            summary.successRate === null
              ? "neutral"
              : summary.successRate >= 0.99
                ? "good"
                : summary.successRate >= 0.9
                  ? "warn"
                  : "bad"
          }
        />
        <Stat
          label="Avg response"
          value={summary.avgForwardMs === null ? "—" : `${summary.avgForwardMs} ms`}
          hint={summary.p95ForwardMs === null ? undefined : `p95 ${summary.p95ForwardMs} ms`}
        />
        <Stat
          label="Failures"
          value={summary.failedForwards.toLocaleString()}
          tone={summary.failedForwards > 0 ? "bad" : "neutral"}
          hint={`${summary.activeEndpoints} endpoint${summary.activeEndpoints === 1 ? "" : "s"} active`}
        />
      </div>

      <Panel title="Request volume" subtitle={`Grouped by ${data.bucketLabel}`}>
        <VolumeChart data={data} />
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Top endpoints">
          {data.topEndpoints.length === 0 ? (
            <p className="p-4 text-sm text-muted">No endpoints yet.</p>
          ) : (
            <ul className="divide-y divide-[var(--line-soft)]">
              {data.topEndpoints.map((endpoint) => (
                <li key={endpoint.endpointId} className="flex items-center gap-3 px-4 py-2.5">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-strong">{endpoint.name}</span>
                    <span className="block truncate font-mono text-[11px] text-muted">
                      /h/{endpoint.slug} · {formatRelative(endpoint.lastReceivedAt)}
                    </span>
                  </span>
                  <span className="shrink-0 text-right font-mono text-[11px]">
                    <span className="block text-strong">{endpoint.total.toLocaleString()}</span>
                    {endpoint.errorRate !== null && endpoint.errorRate > 0 && (
                      <span className="block text-[var(--color-rose-signal)]">
                        {Math.round(endpoint.errorRate * 100)}% failing
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="Errors" subtitle="Grouped by cause">
          {data.errors.length === 0 ? (
            <p className="p-4 text-sm text-muted">
              Nothing failed in this window. That is the good outcome.
            </p>
          ) : (
            <ul className="divide-y divide-[var(--line-soft)]">
              {data.errors.map((group) => (
                <li key={group.reason} className="flex items-start gap-3 px-4 py-2.5">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-mono text-xs text-[var(--color-rose-signal)]">
                      {group.reason}
                    </span>
                    <span className="block truncate text-[11px] text-muted">
                      {group.endpointName ?? "unknown endpoint"} ·{" "}
                      {formatRelative(group.lastSeenAt)}
                    </span>
                  </span>
                  <span className="shrink-0 font-mono text-xs text-strong">×{group.count}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <Panel title="Methods">
        <div className="flex flex-wrap gap-2 p-4">
          {data.methods.map((method) => (
            <span key={method.method} className="flex items-center gap-1.5">
              <MethodChip method={method.method} />
              <span className="font-mono text-xs text-muted">{method.count.toLocaleString()}</span>
            </span>
          ))}
        </div>
      </Panel>
    </div>
  );
}

function Stat({
  label,
  value,
  hint,
  tone = "neutral",
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: "neutral" | "good" | "warn" | "bad";
}) {
  const colour = {
    neutral: "text-strong",
    good: "text-[var(--color-verdant-500)]",
    warn: "text-[var(--color-signal-500)]",
    bad: "text-[var(--color-rose-signal)]",
  }[tone];

  return (
    <div className="rounded-lg border border-line surface-panel px-4 py-3">
      <p className="font-mono text-[10px] tracking-wider text-muted uppercase">{label}</p>
      <p className={`mt-1 text-2xl font-medium ${colour}`}>{value}</p>
      {hint && <p className="mt-0.5 text-[11px] text-muted">{hint}</p>}
    </div>
  );
}

function Panel({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-lg border border-line surface-panel">
      <header className="flex items-baseline gap-2 border-b border-line px-4 py-2.5">
        <h2 className="text-sm font-medium text-strong">{title}</h2>
        {subtitle && <span className="font-mono text-[11px] text-muted">{subtitle}</span>}
      </header>
      {children}
    </section>
  );
}

/**
 * Stacked bars: total requests, with failures highlighted inside the same bar so
 * the failure share is readable without a second chart.
 */
function VolumeChart({ data }: { data: AnalyticsReport }) {
  const points = data.volume;

  const peak = useMemo(() => Math.max(1, ...points.map((point) => point.total)), [points]);

  const width = 900;
  const height = 180;
  const padding = { top: 12, right: 8, bottom: 22, left: 34 };
  const plotWidth = width - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;
  const barWidth = Math.max(1, plotWidth / points.length - 1);

  const labelEvery = Math.max(1, Math.ceil(points.length / 8));

  return (
    <div className="p-3">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-44 w-full"
        role="img"
        aria-label={`Request volume over the last ${data.window}. Peak ${peak} requests per ${data.bucketLabel}.`}
      >
        {/* Horizontal guides with value labels. */}
        {[0, 0.5, 1].map((fraction) => {
          const y = padding.top + plotHeight * (1 - fraction);
          return (
            <g key={fraction}>
              <line
                x1={padding.left}
                x2={width - padding.right}
                y1={y}
                y2={y}
                stroke="var(--line)"
                strokeWidth="1"
                strokeDasharray={fraction === 0 ? undefined : "3 4"}
              />
              <text
                x={padding.left - 6}
                y={y + 3}
                textAnchor="end"
                className="fill-[var(--text-muted)] font-mono"
                fontSize="9"
              >
                {Math.round(peak * fraction)}
              </text>
            </g>
          );
        })}

        {points.map((point, index) => {
          const x = padding.left + (index * plotWidth) / points.length;
          const totalHeight = (point.total / peak) * plotHeight;
          const failedHeight = (point.failed / peak) * plotHeight;
          const okHeight = Math.max(0, totalHeight - failedHeight);

          return (
            <g key={point.bucket}>
              <title>
                {new Date(point.bucket).toLocaleString()} — {point.total} requests
                {point.failed > 0 ? `, ${point.failed} failed` : ""}
              </title>
              {okHeight > 0 && (
                <rect
                  x={x}
                  y={padding.top + plotHeight - totalHeight}
                  width={barWidth}
                  height={okHeight}
                  fill="var(--color-signal-500)"
                  opacity="0.85"
                  rx="1"
                />
              )}
              {failedHeight > 0 && (
                <rect
                  x={x}
                  y={padding.top + plotHeight - failedHeight}
                  width={barWidth}
                  height={failedHeight}
                  fill="var(--color-rose-signal)"
                  rx="1"
                />
              )}
            </g>
          );
        })}

        {points.map((point, index) =>
          index % labelEvery === 0 ? (
            <text
              key={`label-${point.bucket}`}
              x={padding.left + (index * plotWidth) / points.length}
              y={height - 6}
              className="fill-[var(--text-muted)] font-mono"
              fontSize="9"
            >
              {formatBucket(point.bucket, data.window)}
            </text>
          ) : null,
        )}
      </svg>

      <p className="mt-1 flex items-center gap-4 font-mono text-[10px] text-muted">
        <span className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="inline-block h-2 w-2 rounded-sm bg-[var(--color-signal-500)]"
          />
          delivered or captured
        </span>
        <span className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="inline-block h-2 w-2 rounded-sm bg-[var(--color-rose-signal)]"
          />
          failed
        </span>
      </p>
    </div>
  );
}

function formatBucket(iso: string, window: Window): string {
  const date = new Date(iso);
  if (window === "1h" || window === "24h") {
    return date.toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
