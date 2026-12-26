import { NextRequest } from "next/server";
import { z } from "zod";
import { humanRoute, parseBody } from "@/lib/outreach/writing-routes";
import { enrollContacts, MAX_ENROLL_PER_CALL } from "@/lib/outreach/campaign-operations";

const schema = z
  .object({
    contactIds: z.array(z.string().max(100)).max(MAX_ENROLL_PER_CALL).optional(),
    fromSegment: z.boolean().optional(),
  })
  .refine((b) => (b.contactIds?.length ?? 0) > 0 || b.fromSegment, { message: "Pass contactIds or fromSegment: true" });

// POST /api/outreach/campaigns/[id]/enroll - enroll contacts by id and/or from the campaign's segment.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return humanRoute("POST /api/outreach/campaigns/[id]/enroll", "campaigns-enroll", 20, async (userId) =>
    enrollContacts(userId, id, await parseBody(req, schema)),
  );
}
