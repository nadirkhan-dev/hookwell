/**
 * Method chips are colour-coded, but colour is never the only signal — the
 * verb itself is always spelled out (WCAG 1.4.1).
 */
const METHOD_STYLES: Record<string, string> = {
  GET: "text-[var(--color-verdant-500)] border-[var(--color-verdant-500)]/40 bg-[var(--color-verdant-500)]/10",
  POST: "text-[var(--color-signal-500)] border-[var(--color-signal-500)]/40 bg-[var(--color-signal-500)]/10",
  PUT: "text-[var(--color-violet-signal)] border-[var(--color-violet-signal)]/40 bg-[var(--color-violet-signal)]/10",
  PATCH:
    "text-[var(--color-azure-signal)] border-[var(--color-azure-signal)]/40 bg-[var(--color-azure-signal)]/10",
  DELETE:
    "text-[var(--color-rose-signal)] border-[var(--color-rose-signal)]/40 bg-[var(--color-rose-signal)]/10",
};

const FALLBACK = "text-muted border-line surface-raised";

export function MethodChip({ method, className = "" }: { method: string; className?: string }) {
  const style = METHOD_STYLES[method.toUpperCase()] ?? FALLBACK;
  return (
    <span
      className={`inline-flex h-5 shrink-0 items-center rounded border px-1.5 font-mono text-[10px] font-semibold tracking-wider ${style} ${className}`}
    >
      {method.toUpperCase()}
    </span>
  );
}
