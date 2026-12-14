import { GroupListSkeleton } from "@/components/dashboard/group-list";

// The CRM loads inside the card in its own row geometry.
export default function CrmLoading() {
  return (
    <div className="space-y-4">
      <div className="h-9 border-b border-border" />
      <div className="-mx-3 sm:-mx-6 lg:-mx-8">
        <GroupListSkeleton />
      </div>
    </div>
  );
}
