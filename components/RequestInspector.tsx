"use client";

import { useEffect, useMemo, useState } from "react";
import { Button } from "./ui/Button";
import { CopyButton } from "./ui/CopyButton";
import { ErrorNote } from "./ui/ErrorNote";
import { MethodChip } from "./ui/MethodChip";
import { Skeleton } from "./ui/Skeleton";
import { JsonView, tryParseJson } from "./JsonView";
import { formatAbsolute, formatBytes } from "@/lib/format";
import type { RequestDetail } from "@/lib/types";

type Tab = "body" | "headers" | "meta";

interface InspectorProps {
  requestId: string | null;
  onDeleted: (id: string) => void;
}

export function RequestInspector({ requestId, onDeleted }: InspectorProps) {
  const [detail, setDetail] = useState<RequestDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("body");

  useEffect(() => {
    if (!requestId) {
      setDetail(null);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setError(null);

    fetch(`/api/requests/${requestId}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("This request is no longer available.");
        const data: { request: RequestDetail } = await response.json();
        setDetail(data.request);
        setTab("body");
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : "Could not load this request.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [requestId]);

  if (!requestId) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
        <p className="font-mono text-xs tracking-widest text-muted uppercase">
          No request selected
        </p>
        <p className="max-w-xs text-sm text-muted">
          Pick a capture from the tape to see its headers, body, and delivery result.
        </p>
      </div>
    );
  }

  if (loading && !detail) {
    return (
      <div className="flex flex-col gap-3 p-5">
        <Skeleton className="h-6 w-2/3" />
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-5">
        <ErrorNote>{error}</ErrorNote>
      </div>
    );
  }

  if (!detail) return null;

  return (
    <InspectorBody
      detail={detail}
      tab={tab}
      onTab={setTab}
      onDeleted={() => onDeleted(detail.id)}
    />
  );
}

function InspectorBody({
  detail,
  tab,
  onTab,
  onDeleted,
}: {
  detail: RequestDetail;
  tab: Tab;
  onTab: (tab: Tab) => void;
  onDeleted: () => void;
}) {
  const wireLine = `${detail.method} ${detail.path}${detail.query ? `?${detail.query}` : ""} HTTP/1.1`;

  return (
    <div className="flex h-full flex-col">
      <header className="border-b border-line px-5 py-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            {/* The request line as it arrived on the wire — the thing you would
                see in a packet capture, not a prettified summary. */}
            <p className="flex items-center gap-2 font-mono text-sm break-all text-strong">
              <MethodChip method={detail.method} />
              <span>{detail.path}</span>
            </p>
            <p className="mt-1 font-mono text-[11px] text-muted">
              {formatAbsolute(detail.receivedAt)} · {formatBytes(detail.sizeBytes)}
              {detail.ip ? ` · from ${detail.ip}` : ""}
            </p>
          </div>
          <CopyButton value={wireLine} label="Copy line" />
        </div>
      </header>

      <nav className="flex gap-1 border-b border-line px-3 pt-2" aria-label="Request sections">
        {(
          [
            ["body", "Body"],
            ["headers", `Headers (${detail.headers.length})`],
            ["meta", "Deliver"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => onTab(key)}
            aria-current={tab === key ? "page" : undefined}
            className={`rounded-t-md px-3 py-2 text-xs font-medium transition-colors ${
              tab === key
                ? "surface-panel text-strong border-x border-t border-line"
                : "text-muted hover:text-strong"
            }`}
          >
            {label}
          </button>
        ))}
      </nav>

      <div className="scroll-thin min-h-0 flex-1 overflow-auto">
        {tab === "body" && <BodyPane detail={detail} />}
        {tab === "headers" && <HeadersPane detail={detail} />}
        {tab === "meta" && <DeliverPane detail={detail} onDeleted={onDeleted} />}
      </div>
    </div>
  );
}

function BodyPane({ detail }: { detail: RequestDetail }) {
  const [raw, setRaw] = useState(false);
  const parsed = useMemo(
    () => (detail.bodyEncoding === "utf8" ? tryParseJson(detail.body) : { ok: false as const }),
    [detail.body, detail.bodyEncoding],
  );

  if (detail.bodyTruncated) {
    return (
      <p className="p-5 text-sm text-muted">
        The body exceeded the capture size limit and was not stored. Raise{" "}
        <code className="font-mono text-xs text-strong">MAX_BODY_BYTES</code> to keep payloads this
        large.
      </p>
    );
  }

  if (detail.body.length === 0) {
    return <p className="p-5 text-sm text-muted">This request arrived with no body.</p>;
  }

  if (detail.bodyEncoding === "base64") {
    return (
      <div>
        <div className="flex items-center justify-between border-b border-line-soft px-4 py-2">
          <span className="font-mono text-[11px] text-muted">
            binary · {detail.contentType ?? "unknown type"} · shown base64-encoded
          </span>
          <CopyButton value={detail.body} label="Copy base64" />
        </div>
        <pre className="scroll-thin overflow-auto p-4 font-mono text-xs break-all whitespace-pre-wrap">
          {detail.body}
        </pre>
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center justify-between border-b border-line-soft px-4 py-2">
        <span className="font-mono text-[11px] text-muted">
          {detail.contentType ?? "no content type"}
        </span>
        <div className="flex items-center gap-2">
          {parsed.ok && (
            <button
              type="button"
              onClick={() => setRaw((value) => !value)}
              className="font-mono text-[11px] text-muted underline-offset-2 hover:text-strong hover:underline"
            >
              {raw ? "Show formatted" : "Show raw"}
            </button>
          )}
          <CopyButton value={detail.body} label="Copy body" />
        </div>
      </div>
      {parsed.ok && !raw ? (
        <JsonView value={parsed.value} />
      ) : (
        <pre className="scroll-thin overflow-auto p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap">
          {detail.body}
        </pre>
      )}
    </div>
  );
}

function HeadersPane({ detail }: { detail: RequestDetail }) {
  const asText = detail.headers.map(([name, value]) => `${name}: ${value}`).join("\n");

  return (
    <div>
      <div className="flex items-center justify-end border-b border-line-soft px-4 py-2">
        <CopyButton value={asText} label="Copy headers" />
      </div>
      <table className="w-full border-collapse text-left font-mono text-xs">
        <caption className="sr-only">Headers exactly as received, in order</caption>
        <tbody>
          {detail.headers.map(([name, value], index) => (
            <tr key={`${name}-${index}`} className="border-b border-line-soft align-top">
              <th scope="row" className="w-1/3 px-4 py-2 font-medium break-all text-strong">
                {name}
              </th>
              <td className="px-4 py-2 break-all text-body">{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DeliverPane({ detail, onDeleted }: { detail: RequestDetail; onDeleted: () => void }) {
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [curl, setCurl] = useState<string | null>(null);

  useEffect(() => {
    setResult(null);
    setError(null);
    setCurl(null);
  }, [detail.id]);

  async function replay() {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const response = await fetch(`/api/requests/${detail.id}/replay`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ targetUrl: target.trim() }),
      });
      const data: {
        ok?: boolean;
        status?: number;
        error?: string;
        durationMs?: number;
        message?: string;
      } = await response.json();

      if (!response.ok) {
        setError(data.message ?? data.error ?? "The target was rejected.");
      } else if (data.ok) {
        setResult(`Target answered ${data.status} in ${data.durationMs}ms.`);
      } else {
        setError(`Target did not answer: ${data.error}`);
      }
    } catch {
      setError("Could not reach Hookwell to run the replay.");
    } finally {
      setBusy(false);
    }
  }

  async function loadCurl() {
    const response = await fetch(`/api/requests/${detail.id}/curl`);
    if (!response.ok) {
      setError("Could not build a curl command for this request.");
      return;
    }
    const data: { curl: string } = await response.json();
    setCurl(data.curl);
  }

  async function remove() {
    const response = await fetch(`/api/requests/${detail.id}`, { method: "DELETE" });
    if (response.ok) onDeleted();
    else setError("Could not delete this request.");
  }

  return (
    <div className="flex flex-col gap-6 p-5">
      <section className="flex flex-col gap-3">
        <div>
          <h3 className="text-sm font-medium text-strong">Send this request somewhere</h3>
          <p className="mt-1 text-xs text-muted">
            The stored method, headers, and body are sent exactly as captured.
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            value={target}
            onChange={(event) => setTarget(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && target.trim()) void replay();
            }}
            placeholder="http://localhost:4242/webhooks"
            aria-label="Target URL"
            className="h-10 flex-1 rounded-md border border-line surface-panel px-3 font-mono text-xs text-strong placeholder:text-muted/70 focus:border-[var(--color-signal-500)]"
          />
          <Button variant="primary" loading={busy} disabled={!target.trim()} onClick={replay}>
            Send
          </Button>
        </div>
        {result && (
          <p className="rounded-md border border-[var(--color-verdant-500)]/40 bg-[var(--color-verdant-500)]/10 px-3 py-2 font-mono text-xs text-[var(--color-verdant-500)]">
            {result}
          </p>
        )}
        <ErrorNote>{error}</ErrorNote>
      </section>

      {(detail.forwardStatus !== null || detail.forwardError) && (
        <section>
          <h3 className="text-sm font-medium text-strong">Automatic forward</h3>
          <p className="mt-1 font-mono text-xs text-muted">
            {detail.forwardError
              ? `Failed after ${detail.forwardDurationMs ?? 0}ms — ${detail.forwardError}`
              : `Delivered ${detail.forwardStatus} in ${detail.forwardDurationMs ?? 0}ms`}
          </p>
        </section>
      )}

      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-medium text-strong">Reproduce in a terminal</h3>
        {curl === null ? (
          <div>
            <Button size="sm" onClick={loadCurl}>
              Build curl command
            </Button>
          </div>
        ) : (
          <div className="rounded-md border border-line surface-sunken">
            <div className="flex items-center justify-end border-b border-line-soft px-3 py-1.5">
              <CopyButton value={curl} label="Copy command" />
            </div>
            <pre className="scroll-thin overflow-auto p-3 font-mono text-[11px] whitespace-pre-wrap">
              {curl}
            </pre>
          </div>
        )}
      </section>

      <section className="border-t border-line pt-4">
        <Button variant="danger" size="sm" onClick={remove}>
          Delete this request
        </Button>
      </section>
    </div>
  );
}
