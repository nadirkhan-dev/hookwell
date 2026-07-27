import type { RequestSummary } from "@/lib/types";

/** Renders the forward-delivery outcome for a captured request. */
export function ForwardStatus({ request }: { request: RequestSummary }) {
  if (request.forwardError) {
    return (
      <span
        className="font-mono text-[10px] text-[var(--color-rose-signal)]"
        title={request.forwardError}
      >
        forward failed
      </span>
    );
  }

  if (request.forwardStatus === null) return null;

  const ok = request.forwardStatus >= 200 && request.forwardStatus < 400;
  return (
    <span
      className={`font-mono text-[10px] ${ok ? "text-[var(--color-verdant-500)]" : "text-[var(--color-rose-signal)]"}`}
      title={`Forwarded in ${request.forwardDurationMs ?? 0}ms`}
    >
      → {request.forwardStatus}
    </span>
  );
}
