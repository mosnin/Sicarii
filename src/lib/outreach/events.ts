// Signed outbound webhooks (Card 0020, item 51). emitEvent queues one
// WebhookDelivery per active endpoint subscribed to the event; the Inngest
// drain (deliverWebhooks) signs and POSTs them with retries. Never throws into
// the caller: a webhook problem must not break the action that raised it.

import type {Prisma} from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

export const EVENT_TYPES = ["lead.created", "reply.received", "meeting.booked", "stage.changed", "email.sent", "opt_out.recorded"] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export async function queueEvent(db:Pick<Prisma.TransactionClient,"webhookEndpoint"|"webhookDelivery">,userId:string,event:EventType,data:Record<string,unknown>){
    const endpoints = await db.webhookEndpoint.findMany({
      where: { userId, active: true, OR: [{ events: { has: event } }, { events: { isEmpty: true } }] },
      select: { id: true },
    });
    if (endpoints.length === 0) return;
    const payload = JSON.parse(JSON.stringify({ event, createdAt: new Date().toISOString(), data })) as object;
    await db.webhookDelivery.createMany({
      data: endpoints.map((e) => ({ endpointId: e.id, event, payload, nextAttemptAt: new Date() })),
    });
}

export async function emitEvent(userId: string, event: EventType, data: Record<string, unknown>): Promise<void> {
  try {
    await queueEvent(prisma,userId,event,data);
  } catch {
    console.error("emitEvent failed", event);
  }
}
