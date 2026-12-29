import { requireSameView } from "@/lib/admetos/scope";
import { mailRoute, parseBody } from "@/lib/outreach/send-routes";
import { readQueue } from "@/lib/outreach/review-queue";
import { pageQuery } from "@/lib/outreach/review-query";
import { loadSendingSnapshot } from "@/components/outreach/sending-bar-data";

export async function POST(req: Request) {
  return mailRoute(req, "review", "POST /api/outreach/outbox/review", "outbox-read", 120, async (ctx) => {
    requireSameView(req, ctx.userId, ctx.actorId);
    const q = await parseBody(req, pageQuery);
    const page = await readQueue(ctx, q);
    return { page, snapshot: await loadSendingSnapshot(ctx.userId) };
  });
}
