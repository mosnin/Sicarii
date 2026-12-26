import { NextRequest } from "next/server";
import { humanRoute } from "@/lib/outreach/writing-routes";
import { unenrollContact } from "@/lib/outreach/campaign-operations";

// DELETE /api/outreach/campaigns/[id]/enrollments/[contactId] - stop one person's sequence, cancel unsent drafts.
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string; contactId: string }> }) {
  const { id, contactId } = await params;
  return humanRoute("DELETE /api/outreach/campaigns/[id]/enrollments/[contactId]", "campaigns-write", 60, (userId) =>
    unenrollContact(userId, id, contactId),
  );
}
