export function PageSkeleton({ title = "Loading" }: { title?: string }) {
  return (
    <div className="p-3 sm:p-4 space-y-4 overflow-hidden min-h-0 flex-1 animate-pulse">
      <div className="flex items-center justify-between gap-2">
        <div className="h-7 w-40 rounded-md bg-muted" aria-hidden />
        <div className="h-11 w-48 rounded-md bg-muted" aria-hidden />
      </div>
      <div className="flex flex-wrap gap-2">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-11 w-24 rounded-md bg-muted" aria-hidden />
        ))}
      </div>
      <div className="rounded-xl border overflow-hidden">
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
