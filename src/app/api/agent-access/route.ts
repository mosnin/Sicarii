import { z } from "zod";
import { humanRoute, body, query, intParam } from "@/lib/channels/route";
import { getAgentAccess, setAgentAccess } from "@/lib/channels/agent-access";

// GET /api/agent-access?limit=&before= - { enabled, mayBuy, calls, nextBefore,
// refusedCount, totalCount }. Page older calls with before=<nextBefore>.
export async function GET(req: Request) {
  const q = query(req);
  return humanRoute("GET /api/agent-access", { bucket: "agent-access-read", limit: 120 }, async (user, ctx) =>
    getAgentAccess(user.id, {
      admin: ctx.workspaceRole === "admin",
      limit: intParam(q.get("limit")),
      before: q.get("before"),
    }),
  );
}

// POST /api/agent-access - { enabled?, mayBuy? }. Human session only: agents
// can never reach this. Off refuses every agent call; keys are kept.
export async function POST(req: Request) {
  return humanRoute(
    "POST /api/agent-access",
    { bucket: "agent-access-write", limit: 20, admin: true },
    async (_, ctx) =>
      setAgentAccess(
        ctx,
        await body(
          req,
          z
            .object({ enabled: z.boolean().optional(), mayBuy: z.boolean().optional() })
            .strict()
            .refine((input) => input.enabled !== undefined || input.mayBuy !== undefined),
        ),
      ),
  );
}
