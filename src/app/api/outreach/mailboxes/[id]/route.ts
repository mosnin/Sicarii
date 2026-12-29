import { z } from "zod";
import { adminRoute, humanRoute, parseBody } from "@/lib/outreach/send-routes";
import { getMailbox, removeMailbox, updateMailbox } from "@/lib/outreach/mailbox-operations";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Params) {
  return humanRoute("GET /api/outreach/mailboxes/[id]", "mailboxes-read", 60, async ({ userId }) => ({
    mailbox: await getMailbox(userId, (await params).id),
  }));
}

const patchSchema = z.object({
  displayName: z.string().trim().max(200).nullable().optional(),
  status: z.enum(["ACTIVE", "PAUSED"]).optional(),
  dailyCap: z.number().int().min(0).max(2000).optional(),
  warmupStartSends: z.number().int().min(0).max(500).optional(),
  warmupDailyIncrease: z.number().int().min(0).max(100).optional(),
  warmup: z.enum(["start", "stop"]).optional(),
  campaignIds: z.array(z.string().max(64)).max(100).optional(),
});

// PATCH /api/outreach/mailboxes/[id] - rename, pause/resume, cap, warmup, limit to campaigns.
export async function PATCH(req: Request, { params }: Params) {
  return adminRoute("PATCH /api/outreach/mailboxes/[id]", "mailboxes-write", 30, async (_, ctx) => {
    const { id } = await params;
    const patch = await parseBody(req, patchSchema);
    return { mailbox: await updateMailbox(ctx, id, patch) };
  });
}

// DELETE /api/outreach/mailboxes/[id] - disconnect and forget the credentials.
export async function DELETE(_req: Request, { params }: Params) {
  return adminRoute("DELETE /api/outreach/mailboxes/[id]", "mailboxes-write", 30, async (_, ctx) =>
    removeMailbox(ctx, (await params).id),
  );
}
