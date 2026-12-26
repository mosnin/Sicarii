import { z } from "zod";
import { humanRoute, body } from "@/lib/channels/route";
import { createWebhookEndpoint, listWebhookEndpoints } from "@/lib/channels/webhooks";
import { EVENT_TYPES } from "@/lib/outreach/events";

// GET /api/webhook-endpoints - this workspace's signed webhook endpoints (no secrets).
export async function GET() {
  return humanRoute("GET /api/webhook-endpoints", { bucket: "webhook-endpoints-read", limit: 120, admin: true }, async (user) => ({
    endpoints: await listWebhookEndpoints(user.id),
    events: EVENT_TYPES,
  }));
}

const createSchema = z.object({ url: z.string().trim().min(1).max(2000), events: z.array(z.string()).max(20).optional() });

// POST /api/webhook-endpoints - add an endpoint. The signing secret is in this
// response only; it is stored sealed and never shown again.
export async function POST(req: Request) {
  return humanRoute("POST /api/webhook-endpoints", { bucket: "webhook-endpoints-write", limit: 20, admin: true }, async (user) => ({
    endpoint: await createWebhookEndpoint(user.id, await body(req, createSchema)),
  }));
}
