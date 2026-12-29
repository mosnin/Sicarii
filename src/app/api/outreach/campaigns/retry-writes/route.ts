import { NextRequest } from "next/server";
import { z } from "zod";
import { campaignRoute, campaignBody } from "@/lib/outreach/campaign-routes";
import { retryWrites } from "@/lib/outreach/campaign-operations";

const schema = z.strictObject({
  reason: z.enum(["no_tip", "write_failed"]),
  campaignId: z.string().trim().min(1).max(100).optional(),
});

// POST /api/outreach/campaigns/retry-writes - put enrollments the writer gave up on back in line.
export async function POST(req: NextRequest) {
  return campaignRoute(req, "retry", async (c) => retryWrites(c, await campaignBody(req, schema)));
}
