import { NextRequest } from "next/server";
import { OpError } from "@/lib/op-error";
import { campaignRoute, campaignBody } from "@/lib/outreach/campaign-routes";
import {
  campaignEdit,
  getCampaign,
  setCampaignStatus,
  changeCampaign,
} from "@/lib/outreach/campaign-operations";

type Ctx = { params: Promise<{ id: string }> };
export async function GET(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  return campaignRoute(req, "read", async (c) => ({ campaign: await getCampaign(c.userId, id) }));
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  return campaignRoute(req, "edit", async (c) => {
    const campaign = await changeCampaign(c, id, await campaignBody(req, campaignEdit));
    return { campaign: { ...campaign, stats: (await getCampaign(c.userId, id)).stats } };
  });
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  return campaignRoute(req, "archive", async (c) => {
    const values = req.nextUrl.searchParams.getAll("expectedRevision");
    if (values.length !== 1 || !/^\d{1,10}$/.test(values[0]))
      throw new OpError("Reload the campaign before archiving.", 428);
    return { campaign: await setCampaignStatus(c, id, "ARCHIVED", Number(values[0])) };
  });
}
