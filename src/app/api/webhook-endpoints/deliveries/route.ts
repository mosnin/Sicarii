import { humanRoute, query, intParam } from "@/lib/channels/route";
import { listWebhookDeliveries } from "@/lib/channels/webhooks";

// GET /api/webhook-endpoints/deliveries?endpointId=&limit=&payload=1 - the
// Events log, newest first. Never includes secrets.
export async function GET(req: Request) {
  const q = query(req);
  return humanRoute("GET /api/webhook-endpoints/deliveries", { bucket: "webhook-endpoints-read", limit: 120, admin: true }, async (user) => ({
    deliveries: await listWebhookDeliveries(user.id, {
      endpointId: q.get("endpointId") || undefined,
      limit: intParam(q.get("limit")),
      includePayload: q.get("payload") === "1",
    }),
  }));
}
