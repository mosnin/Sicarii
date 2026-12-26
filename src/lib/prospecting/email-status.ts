// Email status as a first-class field (Contact.emailStatus + emailCheckedAt).
//
//   verified  a verifier said the mailbox exists (Bouncer deliverable)
//   risky     the domain accepts everything (catch-all), so nobody can tell
//   guess     inferred from the company's own address format, never verified
//   invalid   a verifier said the mailbox does not exist
//   unknown   we have an address but have not checked it
//
// Only verified (and risky, when the tenant allows it) is ever sent to.
//
// A guess is NOT written to Contact.email (AGENTS.md: never store a value we
// cannot vouch for as the record's email). It lives in
// enrichment.emailGuess, and emailStatus is "guess" only while the contact
// has no email at all. Verifying a guess that comes back deliverable promotes
// it to Contact.email with status verified.

import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { withCredits, type CreditAction } from "@/lib/credits";
import { bouncerVerify, isBouncerConfigured, type EmailVerdict } from "@/lib/providers/bouncer";
import { recordProvenance, CONFIDENCE } from "@/lib/provenance";
import { queueContactEvent, withEvents } from "@/lib/admetos/outbox";

export const EMAIL_STATUSES = ["verified", "risky", "guess", "invalid", "unknown"] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];

// There is no dedicated verification price in CREDIT_COSTS yet. A single
// Bouncer check is priced like a web search (2 credits, about 3x Bouncer's
// per-check cost). Swap to a dedicated "email_verify" action when one exists.
export const VERIFY_CREDIT_ACTION: CreditAction = "email_verify";

/** Map a verifier verdict to a status. A verdict of "unknown" maps to null (no change). */
export function statusFromVerdict(verdict: EmailVerdict): EmailStatus | null {
  switch (verdict) {
    case "deliverable":
      return "verified";
    case "risky":
      return "risky"; // catch-all / accept-all, or Bouncer's own "risky"
    case "undeliverable":
      return "invalid";
    default:
      return null;
  }
}

export interface EmailGuess {
  address: string;
  pattern: string;
  guessedAt: string;
  risky?: boolean;
  checkedAt?: string;
}

function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? { ...(v as Record<string, unknown>) } : {};
}

export function readGuess(enrichment: unknown): EmailGuess | null {
  const g = asObject(enrichment).emailGuess;
  if (!g || typeof g !== "object") return null;
  const o = g as Record<string, unknown>;
  return typeof o.address === "string" && typeof o.pattern === "string" ? (o as unknown as EmailGuess) : null;
}

/** Stamp a status on a contact (no provider call). Used by the waterfall wiring and imports. */
export async function recordEmailStatus(userId: string, contactId: string, status: EmailStatus, source = "manual") {
  const contact = await prisma.contact.findUnique({ where: { id: contactId }, select: { userId: true, email: true } });
  if (!contact || contact.userId !== userId) throw new OpError("Contact not found", 404);
  const updated = await prisma.contact.update({
    where: { id: contactId },
    data: { emailStatus: status, emailCheckedAt: new Date() },
    select: { id: true, email: true, emailStatus: true, emailCheckedAt: true },
  });
  await recordProvenance({ recordType: "contact", recordId: contactId, field: "emailStatus", source, value: status });
  return updated;
}

/**
 * Verify a contact's email with Bouncer (or its stored guess when it has no
 * email). Charged only when the verifier returns a definite answer.
 */
export async function verifyEmail(userId: string, contactId: string) {
  const contact = await prisma.contact.findUnique({
    where: { id: contactId },
    select: { id: true, userId: true, entityId: true, email: true, emailStatus: true, enrichment: true },
  });
  if (!contact || contact.userId !== userId) throw new OpError("Contact not found", 404);
  const guess = contact.email ? null : readGuess(contact.enrichment);
  const address = contact.email?.trim().toLowerCase() || guess?.address;
  if (!address) throw new OpError("This contact has no email or guessed email to verify.", 400);
  if (!isBouncerConfigured()) throw new OpError("Email verification is not configured (set BOUNCER_API_KEY).", 501);

  return withCredits(userId, VERIFY_CREDIT_ACTION, async (pay) => {
    const verdict = await bouncerVerify(address);
    const status = statusFromVerdict(verdict);
    if (!status) {
      // No definite answer: nothing changes and nothing is charged.
      return { contactId, address, status: contact.emailStatus ?? null, verdict, charged: false, message: "The verifier could not give a definite answer. Try again later." };
    }

    const now = new Date();
    let result: { email: string | null; emailStatus: string | null; promoted: boolean };
    if (guess) {
      const enrichment = asObject(contact.enrichment);
      if (status === "verified") {
        // The guess is real: promote it to the record's email.
        enrichment.emailGuess = { ...guess, checkedAt: now.toISOString() };
        await withEvents(
          (tx) =>
            tx.contact.update({
              where: { id: contactId },
              data: { email: address, emailStatus: "verified", emailCheckedAt: now, enrichment: enrichment as Prisma.InputJsonValue },
            }),
          (tx, _c, cfg) => queueContactEvent(tx, cfg, contactId, "contact.updated"),
          prisma,
        );
        await recordProvenance({ recordType: "contact", recordId: contactId, field: "email", source: "bouncer", confidence: CONFIDENCE.bouncer, value: address });
        result = { email: address, emailStatus: "verified", promoted: true };
      } else if (status === "risky") {
        enrichment.emailGuess = { ...guess, risky: true, checkedAt: now.toISOString() };
        await prisma.contact.update({ where: { id: contactId }, data: { emailStatus: "guess", emailCheckedAt: now, enrichment: enrichment as Prisma.InputJsonValue } });
        result = { email: null, emailStatus: "guess", promoted: false };
      } else {
        // Invalid guess: drop it so nobody ever sends to it.
        delete enrichment.emailGuess;
        enrichment.emailGuessRejected = { address, at: now.toISOString() };
        await prisma.contact.update({ where: { id: contactId }, data: { emailStatus: null, emailCheckedAt: now, enrichment: enrichment as Prisma.InputJsonValue } });
        result = { email: null, emailStatus: null, promoted: false };
      }
    } else {
      await prisma.contact.update({ where: { id: contactId }, data: { emailStatus: status, emailCheckedAt: now } });
      result = { email: address, emailStatus: status, promoted: false };
    }

    await pay({ ref: `verify:${contactId}` });
    await recordProvenance({ recordType: "contact", recordId: contactId, field: "emailStatus", source: "bouncer", confidence: CONFIDENCE.bouncer, value: status });
    if (contact.entityId) {
      // Lazy import: fit-score reads guesses from this module.
      const { recomputeFit } = await import("@/lib/prospecting/fit-score");
      await recomputeFit(userId, contact.entityId).catch(() => null);
    }
    return { contactId, address, verdict, status, ...result, charged: true };
  });
}

/**
 * One-off backfill: derive emailStatus from existing provenance. A Bouncer
 * row on "email" or "emailStatus" whose snapshot matches the current email
 * means it was verified; nothing else is assumed (finder rows stay unknown).
 * Only touches this tenant's contacts that have an email and no status yet.
 */
export async function backfillEmailStatus(userId: string, opts: { limit?: number } = {}) {
  const limit = Math.min(Math.max(opts.limit ?? 2000, 1), 10_000);
  const contacts = await prisma.contact.findMany({
    where: { userId, email: { not: null }, emailStatus: null },
    select: { id: true, email: true },
    take: limit,
  });
  if (contacts.length === 0) return { scanned: 0, verified: 0, risky: 0, invalid: 0, unknown: 0 };
  const rows = await prisma.fieldProvenance.findMany({
    where: { recordType: "contact", recordId: { in: contacts.map((c) => c.id) }, field: { in: ["email", "emailStatus"] }, source: "bouncer" },
    select: { recordId: true, field: true, valueSnapshot: true, retrievedAt: true },
  });
  const byContact = new Map<string, typeof rows>();
  for (const r of rows) byContact.set(r.recordId, [...(byContact.get(r.recordId) ?? []), r]);

  const counts = { scanned: contacts.length, verified: 0, risky: 0, invalid: 0, unknown: 0 };
  for (const c of contacts) {
    const prov = byContact.get(c.id) ?? [];
    const statusRow = prov.find((r) => r.field === "emailStatus" && EMAIL_STATUSES.includes(r.valueSnapshot as EmailStatus));
    const emailRow = prov.find((r) => r.field === "email" && r.valueSnapshot?.toLowerCase() === c.email?.toLowerCase());
    const status: EmailStatus = statusRow ? (statusRow.valueSnapshot as EmailStatus) : emailRow ? "verified" : "unknown";
    const checkedAt = statusRow?.retrievedAt ?? emailRow?.retrievedAt ?? null;
    await prisma.contact.update({ where: { id: c.id }, data: { emailStatus: status, emailCheckedAt: checkedAt } });
    if (status === "verified") counts.verified++;
    else if (status === "risky") counts.risky++;
    else if (status === "invalid") counts.invalid++;
    else counts.unknown++;
  }
  return counts;
}
