/**
 * Errors explain what happened and what to do next, in the interface's voice.
 * They never apologise and they are never vague.
 */
export function ErrorNote({ children }: { children: React.ReactNode }) {
  if (!children) return null;
  return (
    <p
      role="alert"
      className="rounded-md border border-[var(--color-rose-signal)]/40 bg-[var(--color-rose-signal)]/10 px-3 py-2 text-sm text-[var(--color-rose-signal)]"
    >
      {children}
    </p>
  );
}
