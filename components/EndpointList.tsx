"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "./ui/Button";
import { EmptyState } from "./ui/EmptyState";
import { ErrorNote } from "./ui/ErrorNote";
import { formatRelative } from "@/lib/format";
import type { EndpointWithStats } from "@/lib/types";

interface EndpointListProps {
  endpoints: EndpointWithStats[];
  projectId: string;
  projects: Array<{ id: string; name: string }>;
}

export function EndpointList({ endpoints, projectId, projects }: EndpointListProps) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    const trimmed = name.trim();
    if (!trimmed) return;

    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/endpoints", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: trimmed, projectId }),
      });
      if (!response.ok) {
        setError("Could not create that endpoint. Names must be 1–80 characters.");
        return;
      }
      const data: { endpoint: { id: string } } = await response.json();
      setName("");
      router.push(`/endpoints/${data.endpoint.id}`);
    } catch {
      setError("Could not reach Hookwell to create the endpoint.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-8 px-4 py-10">
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-medium text-strong">Endpoints</h1>
            <p className="mt-1 text-sm text-muted">
              Each endpoint gets its own capture URL. Give it to a sender and watch what arrives.
            </p>
          </div>

          {projects.length > 1 && (
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium tracking-wide text-muted uppercase">
                Project
              </span>
              <select
                value={projectId}
                onChange={(event) => router.push(`/endpoints?projectId=${event.target.value}`)}
                className="h-9 rounded-md border border-line surface-panel px-2 text-sm text-strong focus:border-[var(--color-signal-500)]"
              >
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        <div className="flex flex-col gap-2 sm:flex-row">
          <label className="sr-only" htmlFor="new-endpoint-name">
            Endpoint name
          </label>
          <input
            id="new-endpoint-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void create();
            }}
            maxLength={80}
            placeholder="Stripe billing (dev)"
            className="h-10 flex-1 rounded-md border border-line surface-panel px-3 text-sm text-strong placeholder:text-muted/70 focus:border-[var(--color-signal-500)]"
          />
          <Button variant="primary" loading={busy} disabled={!name.trim()} onClick={create}>
            Create endpoint
          </Button>
        </div>
        <ErrorNote>{error}</ErrorNote>
      </section>

      {endpoints.length === 0 ? (
        <EmptyState
          title="No endpoints yet"
          description="Name your first endpoint above — something like “Stripe billing (dev)” — and Hookwell will hand you a capture URL."
        />
      ) : (
        <ul className="flex flex-col gap-2">
          {endpoints.map((endpoint) => (
            <li key={endpoint.id}>
              <Link
                href={`/endpoints/${endpoint.id}`}
                className="flex items-center gap-4 rounded-lg border border-line surface-panel px-4 py-3 transition-colors hover:border-[var(--color-signal-500)]"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-strong">
                    {endpoint.name}
                  </span>
                  <span className="block truncate font-mono text-[11px] text-muted">
                    /h/{endpoint.slug}
                    {endpoint.forwardUrl && ` → ${endpoint.forwardUrl}`}
                  </span>
                </span>
                <span className="shrink-0 text-right font-mono text-[11px] text-muted">
                  <span className="block text-strong">{endpoint.requestCount}</span>
                  <span className="block">{formatRelative(endpoint.lastReceivedAt)}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
