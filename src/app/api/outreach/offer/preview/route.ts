export const maxDuration = 60;
import { NextRequest } from "next/server";
import { z } from "zod";
import { humanRoute, parseBody } from "@/lib/outreach/writing-routes";
import { previewEmail } from "@/lib/outreach/offer";

const schema = z.object({
  offer: z.unknown().optional(),
  contactId: z.string().max(100).optional(),
});

// POST /api/outreach/offer/preview - a sample first email for an offer (nothing saved; charges credits).
// Without an offer the saved one is used; without a contact a recent real contact is used.
export async function POST(req: NextRequest) {
  return humanRoute("POST /api/outreach/offer/preview", "offer-preview", 10, async (userId) => {
    const { offer, contactId } = await parseBody(req, schema);
    return { preview: await previewEmail(userId, offer ?? null, contactId) };
  });
}
