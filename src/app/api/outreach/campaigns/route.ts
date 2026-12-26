import { NextRequest } from "next/server";
import { humanRoute, parseBody } from "@/lib/outreach/writing-routes";
import { campaignInput, createCampaign, listCampaigns } from "@/lib/outreach/campaign-operations";

// GET /api/outreach/campaigns?archived=1 - the tenant's campaigns with enrollment counts.
export async function GET(req: NextRequest) {
  const archived = req.nextUrl.searchParams.get("archived") === "1";
  return humanRoute("GET /api/outreach/campaigns", "campaigns-read", 120, async (userId) => ({
    campaigns: await listCampaigns(userId, { includeArchived: archived }),
  }));
}

// POST /api/outreach/campaigns - create a campaign (always DRAFT; activate with PATCH status).
export async function POST(req: NextRequest) {
  return humanRoute("POST /api/outreach/campaigns", "campaigns-write", 30, async (userId) => ({
    campaign: await createCampaign(userId, await parseBody(req, campaignInput)),
  }));
}
