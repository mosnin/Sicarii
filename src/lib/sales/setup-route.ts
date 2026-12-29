import { observed } from "@/lib/admetos/observability";
import { requireSameView } from "@/lib/admetos/scope";
import { OpError } from "@/lib/op-error";
import { adminRoute, humanRoute } from "@/lib/outreach/send-routes";
import { cappedRequest } from "@/lib/rate-limit";
import type { Caller } from "./work";

type Scope = Caller & { admin: boolean };
type Action =
  | "knowledge.read"
  | "knowledge.change"
  | "knowledge.verify"
  | "campaign.review"
  | "sdr.read"
  | "sdr.change"
  | "sdr.simulate";

export async function setupRoute(
  req: Request,
  action: Action,
  apply: (c: Scope, data: unknown) => Promise<unknown>,
) {
  const mutation = action.endsWith(".change");
  const route = mutation ? adminRoute : humanRoute;
  const response = await observed(
    "scalar." + action,
    () =>
      route(
        action,
        mutation ? "setup-change" : "setup-read",
        mutation ? 40 : 90,
        async ({ userId, actorId, admin }) => {
          requireSameView(req, userId, actorId);
          if (!req.headers.has("x-scalar-view"))
            throw new OpError("Reload to confirm the active workspace.", 428);
          const query = new URL(req.url).searchParams;
          const c = { userId, actor: "human:" + actorId, admin };
          if (req.method === "GET") {
            if (new Set(query.keys()).size !== query.size)
              throw new OpError("Use one value for each filter.");
            return apply(c, Object.fromEntries(query));
          }
          if (query.size) throw new OpError("Use a JSON request without URL parameters.");
          if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
            throw new OpError("JSON required.", 415);
          const body = await cappedRequest(req, 64 * 1024);
          if (!body) throw new OpError("Keep the request within 64 KB.", 413);
          const data = await body.json().catch(() => null);
          if (!data) throw new OpError("Check the JSON request.");
          return apply(c, data);
        },
      ),
    req.headers.get("traceparent"),
    2,
  );
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
