/** Loading placeholder with a single sweeping highlight rather than a pulse. */
export function Skeleton({ className = "" }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`relative overflow-hidden rounded surface-raised ${className}`}
    >
      <div className="animate-sweep absolute inset-y-0 w-1/4 bg-gradient-to-r from-transparent via-[var(--line)] to-transparent" />
    </div>
  );
}

export function FeedSkeleton() {
  return (
    <div className="flex flex-col gap-2 p-3" aria-label="Loading captured requests" role="status">
      {[0, 1, 2, 3].map((row) => (
        <Skeleton key={row} className="h-14 w-full" />
      ))}
    </div>
  );
}
