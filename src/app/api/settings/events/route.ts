import { observed } from "@/lib/admetos/observability";
import { requireSameView } from "@/lib/admetos/scope";
import { adminRoute } from "@/lib/outreach/send-routes";
import { checkBus } from "@/lib/sales/setup";

export async function GET(req: Request) {
  const response = await observed(
    "scalar.events.check",
    () =>
      adminRoute("GET subscription status", "events-check", 6, async (c) => {
        requireSameView(req, c.userId, c.actorId);
        return checkBus(c);
      }),
    req.headers.get("traceparent"),
    2,
  );
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
