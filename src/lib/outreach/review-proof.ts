import { createHash } from "node:crypto";
import { z } from "zod";
import type { OutboundEmail, OutreachSettings } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import type { Checked } from "./copy-check";
import { evidenceParts } from "./copy-evidence";
import { buildFooter } from "./footer";

export const reviewSchema = z
  .object({
    revision: z.number().int().min(0).max(2147483646),
    proof: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  })
  .strict();

export const batchSchema = z
  .object({
    reviews: z
      .array(
        reviewSchema.extend({
          id: z
            .string()
            .min(1)
            .max(128)
            .regex(/^[A-Za-z0-9_-]+$/),
        }),
      )
      .min(1)
      .max(200)
      .refine((rows) => new Set(rows.map((r) => r.id)).size === rows.length, "Choose each draft once."),
  })
  .strict();
export type Reviewer = { userId: string; actorId: string };
export type Review = z.infer<typeof reviewSchema>;
export type Batch = z.infer<typeof batchSchema>;

const digest = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("base64url");
const content = (row: OutboundEmail, settings: OutreachSettings) => [
  row.userId,
  row.id,
  row.contactId,
  row.kind,
  row.step,
  row.campaignId,
  row.enrollmentId,
  row.leadId,
  row.mailboxId,
  row.inReplyTo,
  row.threadId,
  row.toAddr,
  row.subject,
  row.body,
  buildFooter(row.kind, settings),
  settings.signatureHtml,
  settings.senderCountry,
  settings.sendToRisky,
];

// This is a version check, never a credential. Bind the rendered copy and
// footer to the workspace, actor, recipient, sender and the decision state.
export const reviewRelations = {
  contact: {
    select: {
      id: true,
      userId: true,
      name: true,
      email: true,
      emailStatus: true,
      company: true,
      title: true,
      status: true,
      location: true,
      entityId: true,
      entity: { select: { userId: true, location: true } },
    },
  },
  mailbox: {
    select: { id: true, userId: true, email: true, displayName: true, provider: true, status: true },
  },
} as const;
type Evidence = Pick<
  import("@/generated/prisma/client").Prisma.OutboundEmailGetPayload<{ include: typeof reviewRelations }>,
  "contact" | "mailbox"
>;
export type ReviewedRow = OutboundEmail & Evidence & Checked;

export function reviewOf(ctx: Reviewer, row: ReviewedRow, s: OutreachSettings): Review {
  const { contact: c, mailbox: m } = row;
  if (
    row.userId !== ctx.userId ||
    s.userId !== ctx.userId ||
    c.userId !== ctx.userId ||
    (c.entity && c.entity.userId !== ctx.userId) ||
    (m && m.userId !== ctx.userId)
  )
    throw new OpError("Draft unavailable in this workspace.", 404);
  return {
    revision: row.reviewRevision,
    proof: digest([
      "review-v1",
      ctx.actorId,
      row.reviewRevision,
      row.status,
      row.updatedAt,
      row.notBefore,
      ...content(row, s),
      ...evidenceParts(row.evidence),
      row.whyPicked,
      row.holdReasons,
      row.approvedBy,
      row.approvedAt,
      row.error,
      row.sentAt,
      row.deliveryFrom,
      row.deliveryFooter,
      row.providerMessageId,
      c.name,
      c.email,
      c.emailStatus,
      c.company,
      c.title,
      c.status,
      c.location,
      c.entityId,
      c.entity?.location,
      m?.email,
      m?.displayName,
      m?.provider,
    ]),
  };
}

export function changed(): never {
  throw new OpError(
    "The draft, source, recipient or sending settings changed. Reload and review the current version.",
    409,
  );
}
export function checkReview(ctx: Reviewer, row: ReviewedRow, s: OutreachSettings, seen: Review) {
  const fresh = reviewOf(ctx, row, s);
  if (fresh.revision !== seen.revision || fresh.proof !== seen.proof) changed();
}

// A reservation rechecks the exact approved message, even if a setting
// changes while the draft is waiting for a daily limit or an office window.
export function stamp(
  row: OutboundEmail & Checked & { mailbox?: Evidence["mailbox"] },
  s: OutreachSettings,
  actor: string,
  at: Date,
  revision: number,
  sender = row.mailbox,
) {
  return digest([
    "dispatch-v1",
    actor,
    at,
    revision,
    ...content(row, s),
    ...evidenceParts(row.evidence),
    row.mailboxId ? [sender?.id, sender?.email, sender?.displayName, sender?.provider] : "workspace pool",
    ...(actor === "autopilot"
      ? [s.autopilotSince, s.autopilotBy, s.autopilotIncludeWaiting, s.allowedLinkDomains, s.allowedPhones]
      : []),
  ]);
}
