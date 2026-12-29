import { campaignCopyPage } from "@/lib/outreach/campaign-grounding";
import { setupRoute } from "@/lib/sales/setup-route";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return setupRoute(req, "campaign.review", (c, query) => campaignCopyPage(c, id, query));
}
