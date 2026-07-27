/**
 * The wordmark reads as a signal arriving at a well: a short descending trace
 * into a basin. Drawn inline as SVG so it inherits theme colours and needs no
 * asset request.
 */
export function Wordmark({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <svg
        viewBox="0 0 28 28"
        width="24"
        height="24"
        aria-hidden="true"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M2 8h4l3 9 4-14 3 9h2" stroke="var(--color-signal-500)" strokeWidth="2" />
        <path
          d="M20 12v6a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4v-4"
          stroke="currentColor"
          strokeWidth="1.5"
          opacity="0.45"
        />
      </svg>
      <span className="text-lg font-bold tracking-tight text-strong">Hookwell</span>
    </span>
  );
}
