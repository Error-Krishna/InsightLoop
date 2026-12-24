export function PageSkeleton({ label = "Loading..." }: { label?: string }) {
  return (
    <div className="space-y-6 p-2 animate-pulse" aria-busy="true" aria-label={label}>
      <div className="grid gap-4 md:grid-cols-3">
        {[1, 2, 3].map((i) => (
          <div key={i} className="h-24 rounded-2xl border border-slate-200/70 bg-slate-100/80" />
        ))}
      </div>
      <div className="h-64 rounded-2xl border border-slate-200/70 bg-slate-100/60" />
    </div>
  );
}

export function TableSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-2.5 animate-pulse" aria-busy="true">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="h-12 rounded-xl bg-slate-100/80" />
      ))}
    </div>
  );
}
