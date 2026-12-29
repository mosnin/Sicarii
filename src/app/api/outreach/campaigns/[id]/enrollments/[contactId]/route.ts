import { NextRequest } from "next/server";
import { campaignRoute } from "@/lib/outreach/campaign-routes";
import { unenrollContact } from "@/lib/outreach/campaign-operations";

// DELETE /api/outreach/campaigns/[id]/enrollments/[contactId] - stop one person's sequence, cancel unsent drafts.
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; contactId: string }> },
) {
  const { id, contactId } = await params;
  return campaignRoute(req, "remove", (c) => unenrollContact(c, id, contactId));
}
