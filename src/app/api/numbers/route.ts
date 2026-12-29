import { humanRoute } from "@/lib/outreach/send-routes";
import { getNumbers, parseNumbersRange } from "@/lib/channels/numbers";
import { observed } from "@/lib/admetos/observability";
import { requireSameView } from "@/lib/admetos/scope";

// Preserve existing read clients. The Activity page also supplies its
// rendered workspace marker so a stale tab cannot show another team.
export async function GET(req: Request) {
  return observed(
    "scalar.sales.activity",
    async () => {
      const response = await humanRoute("GET /api/numbers", "activity-read", 60, async (ctx) => {
        requireSameView(req, ctx.userId, ctx.actorId);
        const q = new URL(req.url).searchParams;
        return getNumbers(
          { userId: ctx.userId, actor: "human:" + ctx.actorId },
          {
            ...parseNumbersRange(q.get("from"), q.get("to")),
            campaignId: q.get("campaignId"),
            mailboxId: q.get("mailboxId"),
            timeZone: q.get("tz") || undefined,
          },
        );
      });
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    },
    req.headers.get("traceparent"),
    2,
  );
}
