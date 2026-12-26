import { z } from "zod";
import { humanRoute, parseBody } from "@/lib/outreach/send-routes";
import { OpError } from "@/lib/op-error";
import {
  approveOutboundEmail,
  cancelOutboundEmail,
  markOutboundSent,
  rejectOutboundEmail,
} from "@/lib/outreach/outbox-operations";

const markSchema = z.object({ sentAt: z.coerce.date().optional() });

// POST /api/outreach/outbox/[id]/approve | reject | cancel | mark-sent
// Human session only: an agent can never approve or send.
export async function POST(req: Request, { params }: { params: Promise<{ id: string; action: string }> }) {
  return humanRoute("POST /api/outreach/outbox/[id]/[action]", "outbox-decide", 120, async ({ userId, actorId }) => {
    const { id, action } = await params;
    switch (action) {
      case "approve":
        return approveOutboundEmail(userId, actorId, id);
      case "reject":
        return { email: await rejectOutboundEmail(userId, id) };
      case "cancel":
        return { email: await cancelOutboundEmail(userId, id) };
      case "mark-sent": {
        const { sentAt } = await parseBody(req, markSchema);
        return { email: await markOutboundSent(userId, actorId, id, { sentAt }) };
      }
      default:
        throw new OpError("Unknown action", 404);
    }
  });
}
