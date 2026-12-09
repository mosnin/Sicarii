import { GroupListSkeleton } from "@/components/dashboard/group-list";

// The Outbox loads in its own geometry: the sending bar, then grouped rows.
export default function OutboxLoading() {
  return (
    <div className="space-y-4" aria-busy="true">
      <div className="h-15.5 rounded-[8px] border border-border bg-card" />
      <div className="h-8" />
      <div className="-mx-3 sm:-mx-6 lg:-mx-8">
        <GroupListSkeleton groups={2} rows={4} />
      </div>
    </div>
  );
}
