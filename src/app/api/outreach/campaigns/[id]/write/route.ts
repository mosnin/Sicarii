export const maxDuration = 60;
import { NextRequest } from "next/server";
import { z } from "zod";
import { campaignRoute, campaignBody } from "@/lib/outreach/campaign-routes";
import { writeEmailForContact } from "@/lib/outreach/writer";

const schema = z.object({ contactId: z.string().min(1).max(100) });

// POST /api/outreach/campaigns/[id]/write - write the next due step for one enrolled contact now
// (instead of waiting for the 15 minute scheduler). The draft lands in the Outbox, PENDING_APPROVAL.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return campaignRoute(req, "write", async (c) => {
    const { contactId } = await campaignBody(req, schema);
    return {
      result: await writeEmailForContact(c.userId, contactId, {
        campaignId: id,
        caller: c,
        createdBy: c.actor.slice(6),
      }),
    };
  });
}
