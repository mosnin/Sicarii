import { Skeleton } from "@/components/ui/skeleton";

// Conversations load in their own geometry: tabs, then two-line rows.
export default function InboxLoading() {
  return (
    <div className="-mx-3 -mt-5 sm:-mx-6 lg:-mx-8" aria-busy="true" aria-label="Loading conversations">
      <div className="h-10 border-b border-border" />
      <div className="divide-y divide-border lg:max-w-95 lg:border-r lg:border-border">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="flex gap-2.5 px-3 py-2.5 sm:px-6 lg:px-3">
            <div className="size-5 animate-pulse rounded-full bg-muted-foreground/60 dark:bg-muted" />
            <div className="flex-1 space-y-1.5">
              <Skeleton className="h-3.5 w-40" />
              <Skeleton className="h-3 w-full" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
