import { Skeleton } from "@/components/ui/skeleton";

// Campaigns load as the table they become.
export default function CampaignsLoading() {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading campaigns">
      <div className="flex justify-end">
        <Skeleton className="h-7 w-32" />
      </div>
      <div className="divide-y divide-border rounded-[8px] border border-border">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="flex h-8 items-center gap-3 px-2">
            <Skeleton className="h-3.5 w-48" />
            <Skeleton className="h-3.5 w-14" />
            <Skeleton className="ml-auto h-3.5 w-64" />
          </div>
        ))}
      </div>
    </div>
  );
}
