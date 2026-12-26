import { z } from "zod";
import { humanRoute, parseBody } from "@/lib/outreach/send-routes";
import { approveAllOutbound } from "@/lib/outreach/outbox-operations";

const schema = z.object({ ids: z.array(z.string().max(64)).max(200).optional() });

// POST /api/outreach/outbox/approve-all { ids? } - approves only the emails that pass the gate.
export async function POST(req: Request) {
  return humanRoute("POST /api/outreach/outbox/approve-all", "outbox-approve-all", 10, async ({ userId, actorId }) => {
    const { ids } = await parseBody(req, schema);
    return approveAllOutbound(userId, actorId, { ids });
  });
}
