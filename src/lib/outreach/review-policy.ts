import { prisma } from "@/lib/prisma";
import { reviewEligibility } from "./review-eligibility";
import { OpError } from "@/lib/op-error";
import { announceMail } from "@/lib/sales/live";
import { authorizeWork, lockMembership } from "@/lib/sales/authority";
import { getOutreachSettings } from "./settings";
import { withdrawMail } from "./withdraw-mail";
import { writeApprovals } from "./review-decisions";
import { reviewOf, reviewRelations } from "./review-proof";
import { autopilotReview } from "./autopilot-review";

export async function changeAutopilot(userId: string, actorId: string, on: boolean, includeWaiting = false) {
  if (!actorId) throw new OpError("Sign in to Admetos to change autopilot.", 403);
  await getOutreachSettings(userId);
  const result = await prisma.$transaction(async (tx) => {
    await lockMembership(tx, userId);
    const binding = await authorizeWork(tx, { userId, actor: "human:" + actorId }, on);
    if (!binding) throw new OpError("Admetos workspace required.", 403);
    if (
      on &&
      !(await tx.outreachSettings.findFirst({
        where: { userId, agentAccessEnabled: true },
        select: { id: true },
      }))
    )
      throw new OpError("Enable agent access before starting autopilot.", 409);
    // A repeated enable replaces the previous mandate. Unsent approvals
    // cannot survive a stop and subsequent start by another admin.
    const pulledBack = await withdrawMail(tx, userId, "agents", null, "human:" + actorId);
    // Use the same clock and precision as the draft creation time.
    const since = on
      ? (await tx.$queryRaw<{ at: Date }[]>`SELECT clock_timestamp()::timestamp(3) AS at`)[0].at
      : null;
    if (on)
      await tx.outreachSettings.update({
        where: { userId },
        data: {
          autopilot: true,
          autopilotBy: actorId,
          autopilotSince: since,
          autopilotIncludeWaiting: includeWaiting,
        },
      });
    return { autopilot: on, autopilotSince: since, includeWaiting: on && includeWaiting, pulledBack };
  });
  await announceMail(userId);
  return result;
}

// The policy worker uses the same ordered receipt write as a person. No
// consent is inferred from labels. Only sequence drafts may enter this path.
export async function approveByPolicy(
  userId: string,
  actorId: string,
  since: Date,
  corpus: string[],
  limit: number,
) {
  const none = { approved: 0, held: 0 };
  const result = await prisma.$transaction(
    async (tx) => {
      const binding = await authorizeWork(tx, { userId, actor: "human:" + actorId }, true);
      if (!binding) return none;
      await tx.$executeRaw`SELECT 1 FROM outreach_settings WHERE "userId"=${userId} FOR SHARE`;
      const current = await tx.outreachSettings.findUnique({ where: { userId } });
      if (
        !current?.autopilot ||
        !current.agentAccessEnabled ||
        current.sendingPaused ||
        current.autopilotBy !== actorId ||
        current.autopilotSince?.getTime() !== since.getTime()
      )
        return none;
      const cap = Math.max(0, Math.min(200, Math.trunc(limit)));
      if (!cap) return none;
      const selected = await tx.$queryRaw<{ id: string }[]>`
      SELECT o.id FROM outbound_emails o
      WHERE o."userId"=${userId} AND o.status='PENDING_APPROVAL'
        AND o.kind IN ('COLD','FOLLOW_UP','BREAKUP') AND o."claimedAt" IS NULL AND o."sentAt" IS NULL
        AND (${current.autopilotIncludeWaiting}::boolean OR o."createdAt">${since}::timestamp)
        AND NOT EXISTS(SELECT 1 FROM scalar_mail_decisions d WHERE d."emailId"=o.id AND d.revision=o."reviewRevision" AND d.action='withdraw')
      ORDER BY o."createdAt",o.id LIMIT ${cap}::int FOR UPDATE SKIP LOCKED`;
      if (!selected.length) return none;
      const rows = await tx.outboundEmail.findMany({
        where: { userId, id: { in: selected.map((r) => r.id) } },
        include: reviewRelations,
        orderBy: { id: "asc" },
      });
      const ctx = { userId, actorId };
      for (const row of rows) reviewOf(ctx, row, current);
      const checks = await reviewEligibility(tx, rows, current);
      const sender = await tx.mailbox.findFirst({
        where: { userId, status: "ACTIVE", provider: { not: "AGENTMAIL" } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { email: true },
      });
      for (const row of rows) {
        checks.get(row.id)!.push(
          ...autopilotReview({
            subject: row.subject,
            body: row.body,
            senderEmail: row.mailbox?.email ?? sender?.email ?? "",
            allowedLinkDomains: current.allowedLinkDomains,
            allowedPhones: current.allowedPhones,
            corpus,
          }),
        );
      }
      const batch = await writeApprovals(tx, ctx, rows, current, checks, false, true);
      return { approved: batch.approved, held: batch.skipped.length };
    },
    { isolationLevel: "RepeatableRead", timeout: 10000 },
  );
  if (result.approved || result.held) await announceMail(userId);
  return result;
}
