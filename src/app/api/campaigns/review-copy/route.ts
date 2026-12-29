import { reviewCampaignGrounding } from "@/lib/outreach/campaign-grounding";
import { setupRoute } from "@/lib/sales/setup-route";

export function POST(req: Request) {
  return setupRoute(req, "campaign.review", reviewCampaignGrounding);
}
