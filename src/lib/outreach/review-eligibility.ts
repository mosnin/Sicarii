import type { Prisma, OutreachSettings } from "@/generated/prisma/client";
import { inferRecipientCountry } from "@/lib/prospecting/compliance";
import { isFreemail, lookupVerdict } from "@/lib/prospecting/compliance-rules";
import { normalizeEmail, emailDomain } from "./suppression";
import { gateEmail, type GateIssue } from "./gate";
import { needsFooter } from "./footer";
import { evidenceIssues } from "./copy-evidence";
import type { ReviewedRow } from "./review-proof";

// One suppression read for the entire locked set. Use current rules directly.
// At dispatch, runGate also checks cached history. A negative verdict at
// either boundary holds the message. No model, provider or network calls.
export async function reviewEligibility(
  tx: Prisma.TransactionClient,
  rows: ReviewedRow[],
  s: OutreachSettings,
) {
  const emails = [...new Set(rows.map((r) => normalizeEmail(r.toAddr)))];
  const domains = [...new Set(emails.map(emailDomain).filter((d): d is string => !!d))];
  const denied = await tx.suppression.findMany({
    where: {
      userId: s.userId,
      undoneAt: null,
      OR: [
        { kind: "EMAIL", value: { in: emails } },
        { kind: "DOMAIN", value: { in: domains } },
      ],
    },
    select: { kind: true, value: true, reason: true },
  });
  const blocks = new Map(denied.map((x) => [x.kind + ":" + x.value, x.kind.toLowerCase() + " " + x.reason]));
  const checks = new Map<string, GateIssue[]>();
  for (const row of rows) {
    const address = normalizeEmail(row.toAddr),
      domain = emailDomain(address);
    const suppress = blocks.get("EMAIL:" + address) ?? blocks.get("DOMAIN:" + domain);
    const c = row.contact;
    const issues = gateEmail({
      ...row,
      contact: c,
      sendToRisky: s.sendToRisky,
      suppressed: suppress !== undefined,
      suppressedReason: suppress ?? null,
    });
    if (!domain || (row.mailbox && address === normalizeEmail(row.mailbox.email)))
      issues.push({ code: "address", message: "Verify the sender and recipient addresses." });
    if (needsFooter(row.kind)) {
      if (!s.postalAddress?.trim() || !s.optOutLine?.trim())
        issues.push({
          code: "sender_details",
          message: "Configure a postal address and plain opt-out before approving.",
        });
      const { country } = inferRecipientCountry({
        contactLocation: c.location,
        entityLocation: c.entity?.location,
        email: c.email,
      });
      const p = lookupVerdict({
        senderCountry: s.senderCountry,
        recipientCountry: country,
        individual: isFreemail(domain),
      });
      if (p.verdict !== "ok_to_email") issues.push({ code: "compliance_" + p.verdict, message: p.reason });
      if (row.mailbox?.provider === "AGENTMAIL")
        issues.push({ code: "provider_policy", message: "This inbox is restricted to verified responses." });
    }
    issues.push(...evidenceIssues(row.evidence));
    checks.set(row.id, issues);
  }
  return checks;
}
