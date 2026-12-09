import { NextRequest } from "next/server";
import { z } from "zod";
import { humanRoute, parseBody } from "@/lib/outreach/writing-routes";
import { campaignPatch, getCampaign, setCampaignStatus, updateCampaign } from "@/lib/outreach/campaign-operations";

type Ctx = { params: Promise<{ id: string }> };

const patchSchema = campaignPatch.extend({
  status: z.enum(["DRAFT", "ACTIVE", "PAUSED", "ARCHIVED"]).optional(),
});

// GET /api/outreach/campaigns/[id] - one campaign with its stats.
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  return humanRoute("GET /api/outreach/campaigns/[id]", "campaigns-read", 120, async (userId) => ({
    campaign: await getCampaign(userId, id),
  }));
}

// PATCH /api/outreach/campaigns/[id] - edit fields and/or change status.
// Status ACTIVE (activate or resume) is a human decision and only possible here.
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  return humanRoute("PATCH /api/outreach/campaigns/[id]", "campaigns-write", 30, async (userId) => {
    const { status, ...fields } = await parseBody(req, patchSchema);
    if (Object.keys(fields).length) await updateCampaign(userId, id, fields);
    if (status) await setCampaignStatus(userId, id, status, "human");
    return { campaign: await getCampaign(userId, id) };
  });
}

// DELETE /api/outreach/campaigns/[id] - archive: stops enrollments, cancels unsent drafts, keeps history.
export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  return humanRoute("DELETE /api/outreach/campaigns/[id]", "campaigns-write", 30, async (userId) => ({
    campaign: await setCampaignStatus(userId, id, "ARCHIVED", "human"),
  }));
}
