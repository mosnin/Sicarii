import { humanRoute } from "@/lib/outreach/send-routes";
import { observed } from "@/lib/admetos/observability";
import { requireSameView } from "@/lib/admetos/scope";
import { workspaceDisplayName } from "@/lib/workspace";
import { loadWorkspaceAnalytics } from "@/lib/analytics";

export function GET(req: Request) {
  return observed(
    "scalar.sales.analytics",
    async () => {
      const response = await humanRoute(
        "GET /api/analytics",
        "analytics-read",
        30,
        async (ctx, { account }) => {
          requireSameView(req, ctx.userId, ctx.actorId);
          const report = await loadWorkspaceAnalytics(
            { userId: ctx.userId, actor: "human:" + ctx.actorId },
            new URL(req.url).searchParams,
          );
          return { ...report, workspaceName: workspaceDisplayName(account) };
        },
      );
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    },
    req.headers.get("traceparent"),
    2,
  );
}
