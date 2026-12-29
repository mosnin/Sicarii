import { Skeleton } from "@/components/ui/skeleton";

// One campaign loads as its header, its numbers and its people.
export default function CampaignLoading() {
  return (
    <div className="space-y-5" aria-busy="true" aria-label="Loading campaign">
      <div className="space-y-2">
        <Skeleton className="h-3 w-20" />
        <Skeleton className="h-6 w-64" />
      </div>
      <Skeleton className="h-15.5 w-full" />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-48 w-full" />
    </div>
  );
}
