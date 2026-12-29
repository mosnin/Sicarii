import { observed } from "@/lib/admetos/observability";
import { humanRoute } from "@/lib/outreach/send-routes";
import { body, checkView } from "@/lib/sales/records/http";
import { campaignOutcomes } from "@/lib/sales/outcomes/report";

// Read only. Keep the audience and the prospective goal out of URLs.
export async function POST(req: Request) {
  return observed(
    "scalar.sales.campaign_outcomes",
    async () => {
      const response = await humanRoute("Campaign outcomes", "outcome-read", 30, async (ctx) => {
        checkView(req, ctx);
        return campaignOutcomes({ userId: ctx.userId, actor: "human:" + ctx.actorId }, await body(req));
      });
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    },
    req.headers.get("traceparent"),
    2,
  );
}
