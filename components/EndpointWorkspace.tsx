"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { TapeFeed } from "./TapeFeed";
import { RequestInspector } from "./RequestInspector";
import { Button } from "./ui/Button";
import { CopyButton } from "./ui/CopyButton";
import { ErrorNote } from "./ui/ErrorNote";
import type { EndpointWithStats } from "@/lib/types";

/**
 * The endpoint workspace: capture URL and settings on top, live tape on the
 * left, inspector on the right. On narrow screens the two panes become one —
 * selecting a request swaps the tape for the inspector.
 */
export function EndpointWorkspace({ endpoint }: { endpoint: EndpointWithStats }) {
  const router = useRouter();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [origin, setOrigin] = useState("");

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const captureUrl = `${origin}/h/${endpoint.slug}`;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <EndpointHeader endpoint={endpoint} captureUrl={captureUrl} onChanged={router.refresh} />

      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(320px,420px)_1fr]">
        <section
          aria-label="Captured requests"
          className={`min-h-0 border-line lg:border-r ${selectedId ? "hidden lg:flex lg:flex-col" : "flex flex-col"}`}
        >
          <TapeFeed
            endpointId={endpoint.id}
            captureUrl={captureUrl}
            selectedId={selectedId}
            onSelect={setSelectedId}
          />
        </section>

        <section
          aria-label="Request detail"
          className={`min-h-0 surface-panel ${selectedId ? "flex flex-col" : "hidden lg:flex lg:flex-col"}`}
        >
          {selectedId && (
            <div className="border-b border-line px-3 py-2 lg:hidden">
              <Button size="sm" variant="ghost" onClick={() => setSelectedId(null)}>
                ← Back to the tape
              </Button>
            </div>
          )}
          <div className="min-h-0 flex-1">
            <RequestInspector requestId={selectedId} onDeleted={() => setSelectedId(null)} />
          </div>
        </section>
      </div>
    </div>
  );
}

function EndpointHeader({
  endpoint,
  captureUrl,
  onChanged,
}: {
  endpoint: EndpointWithStats;
  captureUrl: string;
  onChanged: () => void;
}) {
  const router = useRouter();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [forwardUrl, setForwardUrl] = useState(endpoint.forwardUrl ?? "");
  const [name, setName] = useState(endpoint.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function save() {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const response = await fetch(`/api/endpoints/${endpoint.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: name.trim() || endpoint.name,
          forwardUrl: forwardUrl.trim() === "" ? null : forwardUrl.trim(),
        }),
      });
      const data: { message?: string; error?: string } = await response
        .json()
        .catch(() => ({}) as Record<string, never>);

      if (!response.ok) {
        setError(data.message ?? "That forward URL was rejected. Use an absolute http(s) address.");
        return;
      }
      setSaved(true);
      onChanged();
    } catch {
      setError("Could not save these settings.");
    } finally {
      setBusy(false);
    }
  }

  async function clearHistory() {
    if (!confirm(`Clear every captured request for "${endpoint.name}"? This cannot be undone.`)) {
      return;
    }
    await fetch(`/api/endpoints/${endpoint.id}/requests`, { method: "DELETE" });
    onChanged();
  }

  async function deleteEndpoint() {
    if (!confirm(`Delete "${endpoint.name}" and everything it captured?`)) return;
    const response = await fetch(`/api/endpoints/${endpoint.id}`, { method: "DELETE" });
    if (response.ok) router.push("/endpoints");
  }

  return (
    <header className="border-b border-line surface-panel px-4 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0">
          <h1 className="truncate text-lg font-medium text-strong">{endpoint.name}</h1>
          <p className="font-mono text-[11px] text-muted">
            {endpoint.requestCount} captured
            {endpoint.forwardUrl && ` · forwarding to ${endpoint.forwardUrl}`}
          </p>
        </div>

        <div className="ml-auto flex items-center gap-2">
          <code className="hidden max-w-[46ch] truncate rounded-md border border-line surface-sunken px-2.5 py-1.5 font-mono text-xs text-strong sm:block">
            {captureUrl || "…"}
          </code>
          <CopyButton value={captureUrl} label="Copy capture URL" />
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={settingsOpen}
            onClick={() => setSettingsOpen((open) => !open)}
          >
            Settings
          </Button>
        </div>
      </div>

      {settingsOpen && (
        <div className="mt-3 flex flex-col gap-3 rounded-md border border-line surface-sunken p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium tracking-wide text-muted uppercase">Name</span>
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={80}
                className="h-9 rounded-md border border-line surface-panel px-2.5 text-sm text-strong focus:border-[var(--color-signal-500)]"
              />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium tracking-wide text-muted uppercase">
                Forward every request to
              </span>
              <input
                value={forwardUrl}
                onChange={(event) => setForwardUrl(event.target.value)}
                placeholder="http://localhost:4242/webhooks — leave empty to stop forwarding"
                className="h-9 rounded-md border border-line surface-panel px-2.5 font-mono text-xs text-strong placeholder:text-muted/70 focus:border-[var(--color-signal-500)]"
              />
            </label>
          </div>

          <ErrorNote>{error}</ErrorNote>
          {saved && (
            <p className="font-mono text-xs text-[var(--color-verdant-500)]">Settings saved.</p>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" size="sm" loading={busy} onClick={save}>
              Save changes
            </Button>
            <Button size="sm" onClick={clearHistory}>
              Clear captured requests
            </Button>
            <Button variant="danger" size="sm" className="ml-auto" onClick={deleteEndpoint}>
              Delete endpoint
            </Button>
          </div>
        </div>
      )}
    </header>
  );
}
