export default function PosLoading() {
  return (
    <div
      className="flex-1 min-h-0 h-full flex flex-col xl:flex-row animate-pulse"
      role="status"
      aria-busy="true"
      aria-label="Loading POS"
    >
      <section className="flex-1 flex flex-col min-h-0 border-r">
        <div className="p-2 border-b space-y-1.5">
          <div className="h-11 rounded-md bg-muted" aria-hidden />
          <div className="flex gap-1.5">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-8 w-20 rounded-md bg-muted" aria-hidden />
            ))}
          </div>
        </div>
        <div className="flex-1 p-2 grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-5 gap-1.5 content-start">
          {Array.from({ length: 18 }).map((_, i) => (
            <div
              key={i}
              className="min-h-[58px] rounded-md border border-slate-200 bg-muted/50"
              aria-hidden
            />
          ))}
        </div>
      </section>
      <aside className="hidden xl:flex xl:w-[min(420px,38%)] xl:min-w-[340px] flex-col border-l p-3 space-y-3">
        <div className="h-6 w-28 rounded bg-muted" aria-hidden />
        <div className="h-24 rounded-xl bg-muted/50" aria-hidden />
        <div className="h-24 rounded-xl bg-muted/50" aria-hidden />
        <div className="mt-auto h-11 rounded-md bg-muted" aria-hidden />
      </aside>
      <span className="sr-only">Loading POS</span>
    </div>
  );
}
