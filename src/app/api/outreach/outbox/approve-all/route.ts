import { mailRoute, parseBody } from "@/lib/outreach/send-routes";
import { batchSchema } from "@/lib/outreach/review-proof";
import { decideBatch } from "@/lib/outreach/review-decisions";
import { requireSameView } from "@/lib/admetos/scope";

// Only the explicit, revision-bound set that was presented for review.
export async function POST(req: Request) {
  return mailRoute(
    req,
    "approve_batch",
    "POST /api/outreach/outbox/approve-all",
    "outbox-approve-all",
    10,
    async (ctx) => {
      requireSameView(req, ctx.userId, ctx.actorId);
      return decideBatch(ctx, await parseBody(req, batchSchema));
    },
  );
}
