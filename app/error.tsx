"use client";

import { useEffect } from "react";

/** Route-level error boundary. Errors state what happened and offer a way out. */
export default function ErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 px-6 text-center">
      <p className="font-mono text-xs tracking-widest text-[var(--color-rose-signal)] uppercase">
        Something broke
      </p>
      <h1 className="text-xl font-medium text-strong">This page could not be rendered</h1>
      <p className="max-w-sm text-sm text-muted">
        Check the server logs for details{error.digest ? ` (digest ${error.digest})` : ""}.
      </p>
      <button
        type="button"
        onClick={reset}
        className="mt-2 rounded-md border border-line px-3 py-2 text-sm text-strong transition-colors hover:border-[var(--color-signal-500)]"
      >
        Try again
      </button>
    </main>
  );
}
