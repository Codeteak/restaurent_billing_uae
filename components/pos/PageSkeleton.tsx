/** Full-page placeholder while a route or client data fetch is in flight. */
export function PageSkeleton({ title = "Loading" }: { title?: string }) {
  return (
    <div
      className="p-3 sm:p-4 space-y-4 overflow-hidden min-h-0 flex-1 animate-pulse"
      role="status"
      aria-busy="true"
      aria-label={title}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="h-7 w-40 rounded-md bg-muted" aria-hidden />
        <div className="h-11 w-48 rounded-md bg-muted hidden sm:block" aria-hidden />
      </div>
      <div className="flex flex-wrap gap-2">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-11 w-24 rounded-md bg-muted" aria-hidden />
        ))}
      </div>
      {/* Mobile card skeletons */}
      <div className="md:hidden space-y-2">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="h-[4.5rem] rounded-xl border bg-muted/50" aria-hidden />
        ))}
      </div>
      {/* Desktop table skeleton */}
      <div className="hidden md:block rounded-xl border overflow-hidden">
        {Array.from({ length: 8 }).map((_, i) => (
          <div
            key={i}
            className="h-12 border-t first:border-t-0 bg-muted/40"
            style={{ opacity: 1 - i * 0.08 }}
            aria-hidden
          />
        ))}
      </div>
      <span className="sr-only">{title}</span>
    </div>
  );
}

/** Inline list/table placeholder (keeps page chrome visible). */
export function ListSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="space-y-2 animate-pulse" role="status" aria-busy="true" aria-label="Loading list">
      <div className="md:hidden space-y-2">
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="h-[4.5rem] rounded-xl border bg-muted/50" aria-hidden />
        ))}
      </div>
      <div className="hidden md:block rounded-xl border overflow-hidden">
        {Array.from({ length: rows }).map((_, i) => (
          <div
            key={i}
            className="h-12 border-t first:border-t-0 bg-muted/40"
            style={{ opacity: 1 - i * 0.07 }}
            aria-hidden
          />
        ))}
      </div>
    </div>
  );
}
