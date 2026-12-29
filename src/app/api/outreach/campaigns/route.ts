import { NextRequest } from "next/server";
import { campaignRoute, campaignBody } from "@/lib/outreach/campaign-routes";
import { campaignInput, createCampaign, listCampaigns } from "@/lib/outreach/campaign-operations";

// GET /api/outreach/campaigns?archived=1 - the tenant's campaigns with enrollment counts.
export async function GET(req: NextRequest) {
  const archived = req.nextUrl.searchParams.get("archived") === "1";
  return campaignRoute(req, "read", async (c) => ({
    campaigns: await listCampaigns(c.userId, { includeArchived: archived }),
  }));
}

// POST /api/outreach/campaigns - create a campaign (always DRAFT; activate with PATCH status).
export async function POST(req: NextRequest) {
  return campaignRoute(req, "create", async (c) => ({
    campaign: await createCampaign(c, await campaignBody(req, campaignInput)),
  }));
}
