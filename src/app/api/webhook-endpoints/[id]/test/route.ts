import { humanRoute } from "@/lib/channels/route";
import { sendTestPing } from "@/lib/channels/webhooks";

// POST /api/webhook-endpoints/[id]/test - send a signed "ping" now and return
// the delivery (state delivered | pending | failed, lastStatus, lastError).
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  return humanRoute("POST /api/webhook-endpoints/[id]/test", { bucket: "webhook-test", limit: 10, admin: true }, async (user) => ({
    delivery: await sendTestPing(user.id, (await params).id),
  }));
}
