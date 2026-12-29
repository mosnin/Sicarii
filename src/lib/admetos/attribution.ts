import { z } from "zod";
import type { CampaignResponse, Prisma, OpportunityReview } from "@/generated/prisma/client";
import type { BusConfig, InboundEnvelope } from "./bus";
import { buildEnvelope, formatUrn } from "./objects";
import { orgForTenant, writeOutbox } from "./outbox";

const permission = z.object({
  reference: z.string().uuid(),
  purpose: z.literal("attribution"),
  granted: z.literal(true),
  policyVersion: z.string().regex(/^[a-zA-Z0-9_.-]{1,64}$/),
}).strict();

/** Sharing a form, granting attribution and allowing outreach are distinct choices. */
export function responseGrant(event: InboundEnvelope, now = Date.now()) {
  if (event.type !== "com.admetos.tellme.response.submitted" || event.source !== "adm://tellme" ||
      !event.subject || !/^urn:admetos:tellme:response:[A-Za-z0-9._~-]{1,128}$/.test(event.subject)) return null;
  const parsed = permission.safeParse(event.data.attribution);
  if (!parsed.success || !event.time || !z.string().datetime({ offset: true }).safeParse(event.time).success) return null;
  const occurredAt = new Date(event.time);
  if (!Number.isFinite(occurredAt.getTime()) || occurredAt.getTime() > now) return null;
  return { reference: parsed.data.reference, policy: parsed.data.policyVersion, occurredAt, responseUrn: event.subject };
}

/** A review carries the original receipt too, so it may arrive before the response. */
export function receiptData(row: CampaignResponse) {
  return {
    responseId: row.id, reference: row.reference, occurredAt: row.occurredAt.toISOString(),
    contact: formatUrn("contact", row.contactId),
    consent: { purpose: "attribution", granted: true, policyVersion: row.policy },
  };
}

export async function linkResponse(
  tx: Prisma.TransactionClient, cfg: BusConfig, event: InboundEnvelope, userId: string, contactId: string,
) {
  const grant = responseGrant(event);
  if (!grant || await orgForTenant(tx, cfg, userId) !== event.orgid) return;
  const row = await tx.campaignResponse.create({ data: { ...grant, orgId: event.orgid, userId, contactId } });
  await writeOutbox(tx, buildEnvelope({
    name: "response.attributed", kind: "contact", recordId: contactId, orgId: row.orgId,
    at: new Date(Math.max(Date.now(), grant.occurredAt.getTime())), change: row.id, cause: event,
    data: receiptData(row),
  }));
}

export function reviewEnvelope(row: CampaignResponse, review: OpportunityReview) {
  return buildEnvelope({
    name: "opportunity.reviewed", kind: "deal", recordId: review.entryId, orgId: row.orgId,
    at: review.createdAt, change: review.id,
    data: {
      ...receiptData(row), revision: review.revision, decision: review.decision,
      qualifiedAt: review.qualifiedAt?.toISOString() ?? null, objection: review.objection,
    },
  });
}
