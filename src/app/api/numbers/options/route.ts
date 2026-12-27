import { observed } from "@/lib/admetos/observability";
import { humanRoute } from "@/lib/outreach/send-routes";
import { body, checkView } from "@/lib/sales/records/http";
import { choices } from "@/lib/sales/outcomes/choices";

export async function POST(req: Request) {
  return observed(
    "scalar.sales.report_options",
    async () => {
      const response = await humanRoute("Report options", "outcome-options", 45, async (ctx) => {
        checkView(req, ctx);
        return choices(ctx.userId, await body(req));
      });
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    },
    req.headers.get("traceparent"),
    2,
  );
}
