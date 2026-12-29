// Per-recipient compliance verdict for cold email: GUIDANCE, NOT LEGAL ADVICE.
//
// complianceVerdict(userId, contactId) is what the send engine calls. It
// infers the recipient's country (contact location, then company location,
// then the address's ccTLD), looks up the sender x recipient rule table
// (compliance-rules.ts) and caches the result in ComplianceCheck for 30 days.
// An "unknown" result is retried after 6 hours, then daily.

import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { getOutreachSettings } from "@/lib/outreach/settings";
import { emailDomain, isSuppressed } from "@/lib/outreach/suppression";
import {
  COMPLIANCE_DISCLAIMER,
  countryFromDomain,
  countryFromLocation,
  isFreemail,
  lookupVerdict,
  type Verdict,
} from "@/lib/prospecting/compliance-rules";

const HOUR = 3600 * 1000;
const CACHE_DAYS = 30;
export const UNKNOWN_FIRST_RETRY_MS = 6 * HOUR;
export const UNKNOWN_NEXT_RETRY_MS = 24 * HOUR;

export interface ComplianceResult {
  contactId: string;
  recipient: string;
  senderCountry: string;
  recipientCountry: string | null;
  countrySource: "contact_location" | "company_location" | "email_tld" | null;
  verdict: Verdict;
  reason: string;
  disclaimer: string;
  cached: boolean;
  checkedAt: Date;
  retryAt: Date | null;
}

/** Infer the recipient's country and how we know it. */
export function inferRecipientCountry(input: { contactLocation?: string | null; entityLocation?: string | null; email?: string | null }) {
  const fromContact = countryFromLocation(input.contactLocation);
  if (fromContact) return { country: fromContact, source: "contact_location" as const };
  const fromEntity = countryFromLocation(input.entityLocation);
  if (fromEntity) return { country: fromEntity, source: "company_location" as const };
  const domain = input.email ? emailDomain(input.email) : null;
  const fromTld = domain && !isFreemail(domain) ? countryFromDomain(domain) : null;
  if (fromTld) return { country: fromTld, source: "email_tld" as const };
  return { country: null, source: null };
}

/** When a cached row should be recomputed. */
export function nextRetry(verdict: Verdict, now: Date, previous: { verdict: string; retryAt: Date | null } | null): Date | null {
  if (verdict !== "unknown") return null;
  // First unknown: retry in 6h. Still unknown on a retry: daily after that.
  return new Date(now.getTime() + (previous?.verdict === "unknown" ? UNKNOWN_NEXT_RETRY_MS : UNKNOWN_FIRST_RETRY_MS));
}

export function isFresh(row: { verdict: string; checkedAt: Date; retryAt: Date | null }, now: Date): boolean {
  if (row.verdict === "unknown") return Boolean(row.retryAt && row.retryAt > now);
  return now.getTime() - row.checkedAt.getTime() < CACHE_DAYS * 24 * HOUR;
}

/** The verdict for emailing this contact from the tenant's sender country. */
export async function complianceVerdict(userId: string, contactId: string, opts: { refresh?: boolean } = {}): Promise<ComplianceResult> {
  const contact = await prisma.contact.findUnique({
    where: { id: contactId },
    select: { userId: true, email: true, location: true, entity: { select: { location: true } } },
  });
  if (!contact || contact.userId !== userId) throw new OpError("Contact not found", 404);
  const settings = await getOutreachSettings(userId);
  const senderCountry = (settings.senderCountry || "US").toUpperCase();
  const recipient = contact.email?.trim().toLowerCase() || `contact:${contactId}`;
  const now = new Date();

  const { country, source } = inferRecipientCountry({ contactLocation: contact.location, entityLocation: contact.entity?.location, email: contact.email });

  // The never-email list always wins and is never cached (it can be undone).
  if (contact.email && (await isSuppressed(userId, contact.email)).suppressed) {
    return { contactId, recipient, senderCountry, recipientCountry: country, countrySource: source, verdict: "blocked", reason: "This address is on your never-email list.", disclaimer: COMPLIANCE_DISCLAIMER, cached: false, checkedAt: now, retryAt: null };
  }

  const key = { userId_recipient_senderCountry: { userId, recipient, senderCountry } };
  const cached = await prisma.complianceCheck.findUnique({ where: key });
  if (cached && !opts.refresh && cached.recipientCountry === country && isFresh(cached, now)) {
    return { contactId, recipient, senderCountry, recipientCountry: country, countrySource: source, verdict: cached.verdict as Verdict, reason: cached.reason ?? "", disclaimer: COMPLIANCE_DISCLAIMER, cached: true, checkedAt: cached.checkedAt, retryAt: cached.retryAt };
  }

  const domain = contact.email ? emailDomain(contact.email) : null;
  const result = lookupVerdict({ senderCountry, recipientCountry: country, individual: isFreemail(domain) });
  const retryAt = nextRetry(result.verdict, now, cached && cached.recipientCountry === country ? cached : null);
  const data = { recipientCountry: country, verdict: result.verdict, reason: result.reason.slice(0, 2000), checkedAt: now, retryAt };
  await prisma.complianceCheck.upsert({ where: key, create: { userId, recipient, senderCountry, ...data }, update: data });
  return { contactId, recipient, senderCountry, recipientCountry: country, countrySource: source, verdict: result.verdict, reason: result.reason, disclaimer: COMPLIANCE_DISCLAIMER, cached: false, checkedAt: now, retryAt };
}
