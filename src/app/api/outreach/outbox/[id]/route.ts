import { z } from "zod";
import { humanRoute, parseBody } from "@/lib/outreach/send-routes";
import { editOutboundEmail, getOutboundEmail } from "@/lib/outreach/outbox-operations";

type Params = { params: Promise<{ id: string }> };

// GET /api/outreach/outbox/[id] - one email, with composeUrl ("Open in Gmail").
export async function GET(_req: Request, { params }: Params) {
  return humanRoute("GET /api/outreach/outbox/[id]", "outbox-read", 120, async ({ userId }) => ({ email: await getOutboundEmail(userId, (await params).id) }));
}

const patchSchema = z.object({
  subject: z.string().trim().min(1).max(500).optional(),
  body: z.string().trim().min(1).max(20000).optional(),
  toAddr: z.string().trim().email().max(320).optional(),
});

// PATCH /api/outreach/outbox/[id] - edit a waiting or held email (it goes back to waiting).
export async function PATCH(req: Request, { params }: Params) {
  return humanRoute("PATCH /api/outreach/outbox/[id]", "outbox-edit", 60, async ({ userId }) => {
    const input = await parseBody(req, patchSchema);
    return { email: await editOutboundEmail(userId, (await params).id, input) };
  });
}
