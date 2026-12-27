import { z } from "zod";
import { mailRoute, parseBody } from "@/lib/outreach/send-routes";
import { decideOne } from "@/lib/outreach/review-decisions";
import { reviewSchema } from "@/lib/outreach/review-proof";
import { reviewItem } from "@/lib/outreach/review-queue";
import { requireSameView } from "@/lib/admetos/scope";

type Params = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Params) {
  return mailRoute(req, "review", "GET /api/outreach/outbox/[id]", "outbox-read", 120, async (ctx) => {
    requireSameView(req, ctx.userId, ctx.actorId);
    return { email: await reviewItem(ctx, (await params).id) };
  });
}

const patchSchema = z
  .object({
    review: reviewSchema,
    subject: z.string().trim().min(1).max(500).optional(),
    body: z.string().trim().min(1).max(20000).optional(),
    toAddr: z.string().trim().email().max(320).optional(),
  })
  .strict();

export async function PATCH(req: Request, { params }: Params) {
  return mailRoute(req, "edit", "PATCH /api/outreach/outbox/[id]", "outbox-edit", 60, async (ctx) => {
    requireSameView(req, ctx.userId, ctx.actorId);
    const { review, ...patch } = await parseBody(req, patchSchema);
    const email = await decideOne(ctx, { id: (await params).id, ...review }, { action: "edit", patch });
    return { email: { id: email.id, status: email.status } };
  });
}
