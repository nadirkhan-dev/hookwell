import Link from "next/link";

export default function NotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 px-6 text-center">
      <p className="font-mono text-xs tracking-widest text-muted uppercase">404</p>
      <h1 className="text-xl font-medium text-strong">There is nothing at this address</h1>
      <p className="max-w-sm text-sm text-muted">
        The page may have been deleted, or the link may be wrong.
      </p>
      <Link
        href="/endpoints"
        className="mt-2 rounded-md border border-line px-3 py-2 text-sm text-strong transition-colors hover:border-[var(--color-signal-500)]"
      >
        Go to endpoints
      </Link>
    </main>
  );
}
