"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "./ui/Button";
import { EmptyState } from "./ui/EmptyState";
import { ErrorNote } from "./ui/ErrorNote";
import { FeedSkeleton } from "./ui/Skeleton";
import { MethodChip } from "./ui/MethodChip";
import { ForwardStatus } from "./ui/StatusDot";
import { formatBytes, formatClock } from "@/lib/format";
import { HTTP_METHODS, type RequestSummary } from "@/lib/types";

/**
 * The live tape: captured traffic as a vertical recorder trace.
 *
 * New arrivals stream in over SSE and flash once; the rail and ticks give the
 * feed the shape of a chart recorder rather than a generic table, which is the
 * point — you are watching a signal, not browsing rows.
 */

interface TapeFeedProps {
  endpointId: string;
  captureUrl: string;
  selectedId: string | null;
  onSelect: (id: string) => void;
}

interface FeedState {
  requests: RequestSummary[];
  nextCursor: string | null;
}

export function TapeFeed({ endpointId, captureUrl, selectedId, onSelect }: TapeFeedProps) {
  const [state, setState] = useState<FeedState>({ requests: [], nextCursor: null });
  const [method, setMethod] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [live, setLive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const freshIds = useRef<Set<string>>(new Set());

  const filtersActive = method !== "" || search.trim() !== "";

  const buildQuery = useCallback(
    (cursor?: string) => {
      const params = new URLSearchParams({ limit: "50" });
      if (method) params.set("method", method);
      if (search.trim()) params.set("q", search.trim());
      if (cursor) params.set("before", cursor);
      return params.toString();
    },
    [method, search],
  );

  /* Load (and reload on filter change) with debounce on the search box. */
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setLoading(true);
      fetch(`/api/endpoints/${endpointId}/requests?${buildQuery()}`, {
        signal: controller.signal,
      })
        .then(async (response) => {
          if (!response.ok) throw new Error("Could not load captured requests.");
          const data: FeedState = await response.json();
          setState(data);
          setError(null);
        })
        .catch((cause: unknown) => {
          if (controller.signal.aborted) return;
          setError(cause instanceof Error ? cause.message : "Could not load captured requests.");
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 220);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [endpointId, buildQuery]);

  /* Live updates. EventSource reconnects on its own if the server restarts. */
  useEffect(() => {
    const source = new EventSource(`/api/endpoints/${endpointId}/stream`);

    source.addEventListener("ready", () => setLive(true));
    source.addEventListener("error", () => setLive(false));

    source.addEventListener("request.new", (event) => {
      const request: RequestSummary = JSON.parse((event as MessageEvent<string>).data);
      freshIds.current.add(request.id);
      setState((prev) => ({ ...prev, requests: [request, ...prev.requests] }));
      // Stop flagging it as new once the arrival flash has finished.
      setTimeout(() => freshIds.current.delete(request.id), 1600);
    });

    source.addEventListener("request.updated", (event) => {
      const request: RequestSummary = JSON.parse((event as MessageEvent<string>).data);
      setState((prev) => ({
        ...prev,
        requests: prev.requests.map((item) => (item.id === request.id ? request : item)),
      }));
    });

    source.addEventListener("request.deleted", (event) => {
      const { id }: { id: string } = JSON.parse((event as MessageEvent<string>).data);
      setState((prev) => ({ ...prev, requests: prev.requests.filter((item) => item.id !== id) }));
    });

    source.addEventListener("endpoint.cleared", () => {
      setState({ requests: [], nextCursor: null });
    });

    return () => {
      source.close();
      setLive(false);
    };
  }, [endpointId]);

  async function loadMore() {
    if (!state.nextCursor) return;
    setLoadingMore(true);
    try {
      const response = await fetch(
        `/api/endpoints/${endpointId}/requests?${buildQuery(state.nextCursor)}`,
      );
      if (!response.ok) throw new Error("Could not load older requests.");
      const data: FeedState = await response.json();
      setState((prev) => ({
        requests: [...prev.requests, ...data.requests],
        nextCursor: data.nextCursor,
      }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load older requests.");
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <span className="inline-flex items-center gap-1.5 font-mono text-[11px] tracking-wide text-muted uppercase">
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-full ${
              live ? "animate-pulse-dot bg-[var(--color-signal-500)]" : "bg-[var(--line)]"
            }`}
          />
          {live ? "Capturing" : "Offline"}
        </span>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="feed-search">
            Search paths and bodies
          </label>
          <input
            id="feed-search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search path or body"
            className="h-8 w-44 rounded-md border border-line surface-panel px-2 font-mono text-xs text-strong placeholder:text-muted/70 focus:border-[var(--color-signal-500)]"
          />
          <label className="sr-only" htmlFor="feed-method">
            Filter by method
          </label>
          <select
            id="feed-method"
            value={method}
            onChange={(event) => setMethod(event.target.value)}
            className="h-8 rounded-md border border-line surface-panel px-2 font-mono text-xs text-strong focus:border-[var(--color-signal-500)]"
          >
            <option value="">All methods</option>
            {HTTP_METHODS.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="scroll-thin min-h-0 flex-1 overflow-auto">
        {error && (
          <div className="p-3">
            <ErrorNote>{error}</ErrorNote>
          </div>
        )}

        {loading && state.requests.length === 0 ? (
          <FeedSkeleton />
        ) : state.requests.length === 0 ? (
          <div className="p-4">
            {filtersActive ? (
              <EmptyState
                title="Nothing matches those filters"
                description="Clear the search box or choose a different method to see the full tape again."
                action={
                  <Button
                    size="sm"
                    onClick={() => {
                      setMethod("");
                      setSearch("");
                    }}
                  >
                    Clear filters
                  </Button>
                }
              />
            ) : (
              <EmptyState
                title="Waiting for the first request"
                description="Send anything to this endpoint's capture URL and it will appear here instantly."
                action={<SampleSender captureUrl={captureUrl} />}
              />
            )}
          </div>
        ) : (
          <ol className="tape-rail relative py-2 pr-2 pl-6">
            {state.requests.map((request) => (
              <li key={request.id} className="relative">
                <button
                  type="button"
                  onClick={() => onSelect(request.id)}
                  aria-current={selectedId === request.id ? "true" : undefined}
                  data-fresh={freshIds.current.has(request.id) ? "true" : "false"}
                  className={`tape-tick group relative flex w-full flex-col gap-1 rounded-md border px-3 py-2 text-left transition-colors ${
                    selectedId === request.id
                      ? "border-[var(--color-signal-500)] surface-raised"
                      : "border-transparent hover:surface-raised"
                  } ${freshIds.current.has(request.id) ? "animate-arrive" : ""}`}
                >
                  <span className="flex items-center gap-2">
                    <MethodChip method={request.method} />
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-strong">
                      {request.path}
                      {request.query && <span className="text-muted">?{request.query}</span>}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-muted">
                      {formatClock(request.receivedAt)}
                    </span>
                  </span>
                  <span className="flex items-center gap-2 font-mono text-[10px] text-muted">
                    <span>{formatBytes(request.sizeBytes)}</span>
                    {request.contentType && (
                      <span className="truncate">{request.contentType.split(";")[0]}</span>
                    )}
                    {request.bodyTruncated && (
                      <span className="text-[var(--color-signal-500)]">body dropped</span>
                    )}
                    <ForwardStatus request={request} />
                  </span>
                </button>
              </li>
            ))}
          </ol>
        )}

        {state.nextCursor && (
          <div className="flex justify-center p-3">
            <Button size="sm" loading={loadingMore} onClick={loadMore}>
              Load older requests
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

/** One-click proof that the endpoint works, before wiring up a real sender (US-10). */
function SampleSender({ captureUrl }: { captureUrl: string }) {
  const [sending, setSending] = useState(false);

  return (
    <Button
      variant="primary"
      size="sm"
      loading={sending}
      onClick={async () => {
        setSending(true);
        try {
          await fetch(captureUrl, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-sample-event": "hookwell.demo",
            },
            body: JSON.stringify({
              event: "sample.created",
              sentAt: new Date().toISOString(),
              data: { id: "smp_0001", amount: 4200, currency: "usd" },
            }),
          });
        } finally {
          setSending(false);
        }
      }}
    >
      Send a sample event
    </Button>
  );
}
