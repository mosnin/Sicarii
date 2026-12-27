import { z } from "zod";
import { mailRoute, parseBody } from "@/lib/outreach/send-routes";
import { prepareGmail } from "@/lib/outreach/review-gmail";
import { reviewSchema } from "@/lib/outreach/review-proof";
import { decideBatch, decideOne } from "@/lib/outreach/review-decisions";
import { requireSameView } from "@/lib/admetos/scope";
import { OpError } from "@/lib/op-error";
import { mirrorSent } from "@/lib/outreach/send-history";

const schema = z.object({ review: reviewSchema }).strict();
const mark = schema.extend({ confirmed: z.literal(true), sentAt: z.iso.datetime().optional() });

// Signed-in reviewers only. Manual reconciliation never contacts a provider.
export async function POST(req: Request, { params }: { params: Promise<{ id: string; action: string }> }) {
  return mailRoute(
    req,
    "decide",
    "POST /api/outreach/outbox/[id]/[action]",
    "outbox-decide",
    120,
    async (ctx) => {
      requireSameView(req, ctx.userId, ctx.actorId);
      const { id, action } = await params;
      if (action === "gmail") {
        const { review, sender } = await parseBody(
          req,
          schema.extend({
            confirmed: z.literal(true),
            sender: z.object({ id: z.string().min(1).max(128), email: z.email().max(320) }).strict(),
          }),
        );
        return prepareGmail(ctx, { id, ...review }, sender);
      }
      if (action === "mark-sent" || action === "not-sent") {
        const { review, sentAt } = await parseBody(req, mark);
        const email = await decideOne(
          ctx,
          { id, ...review },
          action === "not-sent"
            ? { action: "not_sent" }
            : { action: "mark_sent", sentAt: sentAt ? new Date(sentAt) : undefined },
        );
        const mirrored =
          action === "mark-sent" ? await mirrorSent(ctx.userId, id).catch(() => false) : undefined;
        return { email: { id, status: email.status }, mirrored };
      }
      const { review } = await parseBody(req, schema);
      if (action === "approve") {
        const { email, issues } = await decideBatch(ctx, { reviews: [{ id, ...review }] }, true);
        return { email: email && { id, status: email.status }, issues };
      }
      if (action === "reject" || action === "cancel") {
        const email = await decideOne(ctx, { id, ...review }, { action });
        return { email: { id, status: email.status } };
      }
      throw new OpError("Unknown action", 404);
    },
  );
}
