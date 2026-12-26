import { Skeleton } from "@/components/ui/skeleton";

// Inbound loads in its own geometry: the tab row, then a panel of rows.
export default function InboundLoading() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading inbound">
      <div className="h-9 border-b border-border" />
      <div className="rounded-2xl border border-border">
        <div className="h-10 border-b border-border" />
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="space-y-1.5 border-b border-border px-3 py-3 last:border-b-0">
            <Skeleton className="h-3.5 w-48" />
            <Skeleton className="h-3 w-72 max-w-full" />
          </div>
        ))}
      </div>
    </div>
  );
}
