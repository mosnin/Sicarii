import { prisma } from "@/lib/prisma";
import { checkOutreach } from "@/lib/outreach-permissions";
import { OpError } from "@/lib/op-error";
import { checkBounceRate } from "./sender";
import { getOutreachSettings } from "./settings";
import { gmailComposeUrl } from "./outbox-operations";
import { buildFooter } from "./footer";
import { runGate } from "./gate";
import { commitReview, receipt } from "./review-decisions";
import { changed, stamp, type Reviewer, type Review } from "./review-proof";
import { reserveInTransaction } from "./reservation";
import { evidenceIssues } from "./copy-evidence";
import { canUseGmail } from "./review-handoff";

// Produce a single compose link after a deliberate human handoff. The
// visitor must open the link themselves. Never call the provider here.
// A lost response leaves a receipt in Check delivery, never a fresh send.
export async function prepareGmail(
  ctx: Reviewer,
  input: Review & { id: string },
  sender: { id: string; email: string },
) {
  const { userId, actorId } = ctx;
  const preview = await prisma.outboundEmail.findFirst({
    where: { userId, id: input.id, contact: { is: { userId } } },
    include: { contact: { select: { email: true, emailStatus: true } } },
  });
  if (!preview || !canUseGmail(preview)) changed();
  const settings = await getOutreachSettings(userId);
  if (await checkBounceRate(userId, settings))
    throw new OpError("Sending is paused. Check sending settings.", 409);
  const issues = await runGate(userId, preview, preview.contact, settings);
  if (issues.length) throw new OpError(issues[0].message, 409);
  await checkOutreach(preview.contactId);
  return commitReview(
    ctx,
    [input],
    async (tx, [row], s) => {
      if (
        !canUseGmail(row) ||
        row.contactId !== preview.contactId ||
        row.toAddr !== preview.toAddr ||
        row.kind !== preview.kind ||
        (row.mailboxId && row.mailboxId !== sender.id)
      )
        changed();
      const box = await tx.mailbox.findFirst({
        where: {
          id: sender.id,
          userId,
          email: sender.email,
          provider: "GMAIL",
          status: "ACTIVE",
        },
        select: { id: true, email: true, displayName: true, provider: true, userId: true, status: true },
      });
      if (!box) throw new OpError("Reconnect this Gmail inbox or choose another sending method.", 409);
      const [issue] = evidenceIssues(row.evidence);
      if (issue) throw new OpError(issue.message, 409);
      const now = new Date();
      const revision = row.reviewRevision + 1;
      const seal = stamp({ ...row, mailboxId: box.id }, s, actorId, now, revision, box);
      const claim = await tx.outboundEmail.update({
        where: { id: row.id, userId, status: "PENDING_APPROVAL", reviewRevision: row.reviewRevision },
        data: {
          mailboxId: box.id,
          status: "SENDING",
          reviewRevision: revision,
          claimedAt: now,
          approvedAt: now,
          approvedBy: actorId,
          approvalStamp: seal,
        },
      });
      const result = await reserveInTransaction(tx, userId, claim, box.id, now);
      if (result.state !== "reserved")
        throw new OpError(
          result.state === "wait"
            ? "Sending is waiting for an available inbox, capacity or office hours. Try again later."
            : "Current sending checks did not pass. Check the recipient, inbox and sending settings.",
          409,
        );
      if (result.mailbox.provider !== "GMAIL" || result.mailbox.email !== sender.email) changed();
      const composeUrl = gmailComposeUrl({ ...row, body: row.body + buildFooter(row.kind, s) }, box.email);
      if (composeUrl.length > 7500) throw new OpError("Shorten the message before opening it in Gmail.", 400);
      await tx.outboundEmail.update({
        where: { id: row.id, userId },
        data: {
          status: "MAYBE_SENT",
          claimedAt: null,
          error:
            "Reserved for manual delivery in Gmail. Check the Sent folder before resolving this message.",
        },
      });
      await tx.salesMailDecision.create({ data: receipt(row, "human:" + actorId, "gmail", "MAYBE_SENT") });
      return { composeUrl };
    },
    true,
  );
}
