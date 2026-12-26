export const maxDuration = 60;
import { NextRequest } from "next/server";
import { z } from "zod";
import { humanRoute, parseBody } from "@/lib/outreach/writing-routes";
import { writeEmailForContact } from "@/lib/outreach/writer";

const schema = z.object({ contactId: z.string().min(1).max(100) });

// POST /api/outreach/campaigns/[id]/write - write the next due step for one enrolled contact now
// (instead of waiting for the 15 minute scheduler). The draft lands in the Outbox, PENDING_APPROVAL.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return humanRoute("POST /api/outreach/campaigns/[id]/write", "outreach-write", 20, async (userId) => {
    const { contactId } = await parseBody(req, schema);
    return { result: await writeEmailForContact(userId, contactId, { campaignId: id, createdBy: userId }) };
  });
}
