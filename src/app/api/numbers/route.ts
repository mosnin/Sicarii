import { humanRoute, query } from "@/lib/channels/route";
import { getNumbers, parseNumbersRange } from "@/lib/channels/numbers";

// GET /api/numbers?from=&to=&campaignId=&mailboxId=&tz= - the Numbers page:
// daily series, funnel, breakdowns by campaign and inbox, credit usage.
// Range defaults to the last 30 days; at most 366.
export async function GET(req: Request) {
  const q = query(req);
  return humanRoute("GET /api/numbers", { bucket: "numbers-read", limit: 60 }, async (user) =>
    getNumbers(user.id, {
      ...parseNumbersRange(q.get("from"), q.get("to")),
      campaignId: q.get("campaignId"),
      mailboxId: q.get("mailboxId"),
      timeZone: q.get("tz") || undefined,
    }),
  );
}
