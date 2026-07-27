import type { ReactNode } from "react";

/**
 * An empty screen is an invitation to act: every empty state names the next
 * step rather than merely reporting that there is nothing here.
 */
export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-line px-6 py-14 text-center">
      <div
        aria-hidden="true"
        className="flex h-9 w-9 items-center justify-center rounded-full border border-line font-mono text-sm text-muted"
      >
        ∅
      </div>
      <h3 className="text-sm font-medium text-strong">{title}</h3>
      <p className="max-w-sm text-sm text-muted">{description}</p>
      {action}
    </div>
  );
}
