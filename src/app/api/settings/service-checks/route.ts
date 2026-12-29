import { observed } from "@/lib/admetos/observability";
import { requireSameView } from "@/lib/admetos/scope";
import { OpError } from "@/lib/op-error";
import { adminRoute } from "@/lib/outreach/send-routes";
import { publicServiceHistory } from "@/lib/sales/setup";

export async function GET(req: Request) {
  const response = await observed(
    "scalar.service.checks",
    () =>
      adminRoute("GET public service checks", "service-checks", 6, async (c) => {
        requireSameView(req, c.userId, c.actorId);
        if (!req.headers.has("x-scalar-view"))
          throw new OpError("Reload to confirm the active workspace.", 428);
        if (new URL(req.url).search) throw new OpError("Service checks use the current deployment.");
        const view = await publicServiceHistory(c);
        if (view.state === "unavailable")
          throw new OpError(
            "The service history is unavailable. Check the Cloudflare receiver and deployment identity.",
            502,
          );
        return view;
      }),
    req.headers.get("traceparent"),
    2,
  );
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
