import { z } from "zod";
import { observed } from "@/lib/admetos/observability";
import { requireSameView } from "@/lib/admetos/scope";
import { body, humanRoute, query } from "@/lib/channels/route";
import { disconnect, listConnections } from "@/lib/oauth-client/connections";
import { OpError } from "@/lib/op-error";
import { cappedRequest } from "@/lib/rate-limit";

const scope = z.enum(["personal", "workspace"]);
const params = z.object({ scope, before: z.string().min(1).max(180).optional() }).strict();
const decision = z.object({ scope, id: z.string().regex(/^[a-zA-Z0-9_-]{1,120}$/) }).strict();

function connections(req: Request, change: boolean) {
  const op = change ? "disconnect" : "connections";
  return observed(
    "scalar.oauth." + op,
    async () => {
      const response = await humanRoute(
        "OAuth " + op,
        { bucket: "oauth-" + op, limit: change ? 30 : 120 },
        async (user, ctx) => {
          requireSameView(req, user.id, ctx.actor.id);
          if (!req.headers.has("x-scalar-view"))
            throw new OpError("Reload to confirm the active workspace.", 428);
          const viewer = { accountId: user.id, actorId: ctx.actor.id, admin: ctx.workspaceRole === "admin" };
          if (!change) {
            const search = query(req);
            for (const key of search.keys())
              if (search.getAll(key).length !== 1) throw new OpError("Duplicate parameter.");
            const input = params.parse(Object.fromEntries(search));
            return listConnections(viewer, input.scope, input.before);
          }
          const small = await cappedRequest(req, 1024);
          if (!small) throw new OpError("Request is too large.", 413);
          const input = await body(small, decision);
          return disconnect(viewer, input.scope, input.id);
        },
      );
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    },
    req.headers.get("traceparent"),
    2,
  );
}

export const GET = (req: Request) => connections(req, false);
export const POST = (req: Request) => connections(req, true);
