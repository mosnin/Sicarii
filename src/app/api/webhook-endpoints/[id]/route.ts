import { z } from "zod";
import { humanRoute, body } from "@/lib/channels/route";
import { deleteWebhookEndpoint, updateWebhookEndpoint } from "@/lib/channels/webhooks";

type Ctx = { params: Promise<{ id: string }> };

const patchSchema = z.object({
  url: z.string().trim().min(1).max(2000).optional(),
  events: z.array(z.string()).max(20).optional(),
  active: z.boolean().optional(),
});

// PATCH /api/webhook-endpoints/[id] - change url, events, or turn it on/off.
export async function PATCH(req: Request, { params }: Ctx) {
  return humanRoute("PATCH /api/webhook-endpoints/[id]", { bucket: "webhook-endpoints-write", limit: 30, admin: true }, async (user) => ({
    endpoint: await updateWebhookEndpoint(user.id, (await params).id, await body(req, patchSchema)),
  }));
}

// DELETE /api/webhook-endpoints/[id] - remove it and its delivery log.
export async function DELETE(_req: Request, { params }: Ctx) {
  return humanRoute("DELETE /api/webhook-endpoints/[id]", { bucket: "webhook-endpoints-write", limit: 30, admin: true }, async (user) =>
    deleteWebhookEndpoint(user.id, (await params).id),
  );
}
