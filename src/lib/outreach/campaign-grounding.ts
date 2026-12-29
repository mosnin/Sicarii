import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { currentKnowledge } from "@/lib/knowledge-store";
import { OpError } from "@/lib/op-error";
import { workAccess } from "@/lib/sales/authority";
import { issuer } from "@/lib/sales/plans/context";
import { readSnapshot } from "@/lib/sales/snapshot";
import { databaseNow } from "@/lib/sales/work-dispatch";
import type { Caller } from "@/lib/sales/work";
import { withEvidence } from "./copy-check";
import { sourceIds, type Assessment } from "./copy-evidence";

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const revision = z.int().min(0).max(2147483647);
export const campaignGroundingSchema = z.strictObject({
  schemaVersion: z.literal(1).optional(),
  campaignId: id,
  expectedRevision: revision.optional(),
  expectedKnowledgeRevision: revision.optional(),
  stepIds: z.array(id).min(1).max(20).optional(),
  draftRevisions: z.array(revision).min(1).max(20).optional(),
  after: id.optional(),
  limit: z.int().min(1).max(20).optional(),
});
export const copyDescription =
  "Check open campaign drafts for unsupported claims. Start with campaignId. Page using next as after with expectedRevision and expectedKnowledgeRevision. For 1 to 20 exact drafts use their IDs as stepIds with expectedRevision and optional parallel draftRevisions. No message text, approval or send.";
function parse(raw: unknown) {
  const q = campaignGroundingSchema.safeParse(raw);
  if (!q.success) throw new OpError("Check the campaign, revision and up to 20 draft IDs.");
  const { stepIds, draftRevisions, after, limit, expectedRevision, expectedKnowledgeRevision } = q.data;
  if (
    stepIds &&
    (new Set(stepIds).size !== stepIds.length || after || limit || expectedRevision === undefined)
  )
    throw new OpError("Choose unique drafts and supply the campaign revision without paging fields.");
  if (draftRevisions && draftRevisions.length !== stepIds?.length)
    throw new OpError("Supply one revision per selected draft, in order.");
  if (after && (expectedRevision === undefined || expectedKnowledgeRevision === undefined))
    throw new OpError("Continue with the same campaign and knowledge revisions.");
  return q.data;
}
const stale = () => new OpError("The campaign, drafts or sources changed. Start a new review.", 409);
function summary(evidence: Assessment) {
  const issues = [...new Set(evidence.findings.flatMap((f) => ("issue" in f ? [f.issue] : [])))];
  const quotes = sourceIds(evidence);
  return {
    state: evidence.state,
    ...(issues.length ? { issues } : {}),
    ...(quotes.length ? { sourceIds: quotes } : {}),
  };
}

// The resource is the stored draft at a campaign step. Never accept caller
// copy, a client-supplied reviewer, an account ID or an external model verdict.
export function reviewCampaignGrounding(c: Caller, raw: unknown) {
  return inspect(c, raw, false);
}

const page = z.strictObject({
  expectedRevision: z
    .string()
    .regex(/^[1-9][0-9]{0,9}$/)
    .transform(Number),
  after: id.optional(),
  expectedKnowledgeRevision: z
    .string()
    .regex(/^[0-9]{1,10}$/)
    .transform(Number)
    .optional(),
});
export function campaignCopyPage(c: Caller, campaignId: string, raw: unknown) {
  if (!c.actor.startsWith("human:")) throw new OpError("Open the campaign as a workspace member.", 403);
  const parsed = page.safeParse(raw);
  if (!parsed.success) throw new OpError("Check the campaign page.");
  return inspect(c, { campaignId, ...parsed.data, limit: 8 }, true);
}
function inspect(c: Caller, raw: unknown, showSubject: boolean) {
  const q = parse(raw);
  const { campaignId, stepIds, after, draftRevisions } = q;
  const { userId } = c;
  return readSnapshot(async (tx) => {
    const { binding } = await workAccess(tx, c, { tool: "sales_review_copy" });
    if (!binding || !issuer() || binding.issuer !== issuer())
      throw new OpError("Use the original Admetos workspace.", 403);
    const campaign = await tx.campaign.findFirst({
      where: { userId, id: campaignId },
      select: { revision: true, status: true },
    });
    if (!campaign) throw new OpError("Campaign unavailable.", 404);
    const { revision: knowledgeRevision } = await currentKnowledge(tx, userId);
    if (
      (q.expectedRevision !== undefined && q.expectedRevision !== campaign.revision) ||
      (q.expectedKnowledgeRevision !== undefined && q.expectedKnowledgeRevision !== knowledgeRevision)
    )
      throw stale();
    const scope: Prisma.OutboundEmailWhereInput = {
      userId,
      campaignId,
      contact: { is: { userId } },
      OR: [{ mailboxId: null }, { mailbox: { is: { userId } } }],
      AND: [{ OR: [{ enrollmentId: null }, { enrollment: { is: { userId, campaignId } } }] }],
    };
    const anchor = after
      ? await tx.outboundEmail.findFirst({
          where: { ...scope, id: after },
          select: { id: true, createdAt: true },
        })
      : null;
    if (after && !anchor) throw stale();
    const limit = stepIds?.length ?? q.limit ?? 10;
    const rows = await tx.outboundEmail.findMany({
      where: {
        AND: [
          scope,
          ...(anchor
            ? [
                {
                  OR: [
                    { createdAt: { gt: anchor.createdAt } },
                    { createdAt: anchor.createdAt, id: { gt: anchor.id } },
                  ],
                },
              ]
            : []),
        ],
        ...(stepIds ? { id: { in: stepIds } } : {}),
        sentAt: null,
        status: { in: ["PENDING_APPROVAL", "HELD", "APPROVED"] },
      },
      select: {
        id: true,
        userId: true,
        subject: true,
        body: true,
        sentAt: true,
        status: true,
        step: true,
        reviewRevision: true,
      },
      take: limit + 1,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    const selected = stepIds
      ? stepIds.map((id, i) => {
          const row = rows.find((r) => r.id === id);
          if (!row || (draftRevisions && draftRevisions[i] !== row.reviewRevision)) throw stale();
          return row;
        })
      : rows.slice(0, limit);
    const drafts = await withEvidence(tx, userId, selected);
    const items = drafts.map(({ id, step, status, reviewRevision, evidence, subject }) => {
      if (!evidence) throw stale();
      return {
        id,
        step: step + 1,
        revision: reviewRevision,
        status,
        ...summary(evidence),
        ...(showSubject ? { subject: subject.slice(0, 200) } : {}),
      };
    });
    return {
      schemaVersion: 1,
      campaignId,
      revision: campaign.revision,
      knowledgeRevision,
      checkedAt: (await databaseNow(tx)).toISOString(),
      items,
      next: rows.length > limit ? items[limit - 1].id : null,
    };
  });
}
export type CopyPage = Awaited<ReturnType<typeof reviewCampaignGrounding>>;
