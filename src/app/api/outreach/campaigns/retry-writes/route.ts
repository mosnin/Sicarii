import { NextRequest } from "next/server";
import { z } from "zod";
import { humanRoute, parseBody } from "@/lib/outreach/writing-routes";
import { retryWrites } from "@/lib/outreach/campaign-operations";

const schema = z.object({
  reason: z.enum(["no_tip", "write_failed"]),
  campaignId: z.string().max(100).optional(),
});

// POST /api/outreach/campaigns/retry-writes - put enrollments the writer gave up on back in line.
export async function POST(req: NextRequest) {
  return humanRoute("POST /api/outreach/campaigns/retry-writes", "campaigns-write", 10, async (userId) =>
    retryWrites(userId, await parseBody(req, schema)),
  );
}
