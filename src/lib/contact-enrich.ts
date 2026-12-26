// Per-field contact enrichment (LinkedIn / work email / phone), shared by the
// REST route and the MCP `enrich_contact` tool so both behave identically.
//
// HARD ACCURACY RULE: never attach data for a same-name stranger or the wrong
// company. The company domain must come from a STRONG source (the contact's own
// website, their linked entity, or a corporate work-email domain) - never
// guessed from a free-text company name. Found emails must be at the company
// domain; people-directory matches require first AND last name to match. Prefer
// returning nothing over a wrong value.

import { prisma } from "@/lib/prisma";
import { queueContactEvent, withEvents } from "@/lib/admetos/outbox";
import { OpError } from "@/lib/crm-operations";
import { withCredits } from "@/lib/credits";
import { exaFindLinkedIn, isExaConfigured } from "@/lib/exa";
import { findWorkEmail, findMobile, isPipe0Configured } from "@/lib/pipe0";
import { getPeopleAtCompany, isExploriumConfigured } from "@/lib/explorium";
import { recordProvenance, CONFIDENCE } from "@/lib/provenance";
import { findVerifiedEmail, isEmailWaterfallConfigured } from "@/lib/enrich/email-waterfall";

export type Field = "linkedin" | "email" | "phone";

export interface EnrichContactResult {
  contact: unknown;
  via?: string;
  value?: string;
  message?: string;
}

const FREEMAIL = new Set([
  "gmail.com",
  "yahoo.com",
  "outlook.com",
  "hotmail.com",
  "icloud.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "live.com",
  "msn.com",
]);

// A single, well-formed address (exactly one @, a dotted domain).
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isEmail = (s?: string | null): s is string => Boolean(s) && EMAIL_RE.test(s!.trim());

// Never combine an echoed search request, a person in a different row
// and the first phone number in a nested result. A record carries its own
// identity. Conflicting rows and ambiguous numbers produce no match.
type Row = Record<string, unknown>;
const normalize = (s: string) => s.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
const str = (x: unknown) => (typeof x === "string" ? x.trim() : "");
function matchedValue(raw: unknown, first: string, last: string, domain: string, field: "email" | "phone") {
  const candidates = new Set<string>();
  const expected = normalize(first + " " + last);
  let seen = 0;
  const visit = (value: unknown, depth = 0): void => {
    if (depth > 5 || ++seen > 250 || !value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 250)) visit(item, depth + 1);
      return;
    }
    const row = value as Row;
    for (const k of ["records", "results", "data", "people", "output", "person", "contacts", "result"])
      if (row[k]) visit(row[k], depth + 1);
    const names = [row.full_name, row.name, row.fullName].map(str).filter(Boolean).map(normalize);
    const f = str(row.first_name ?? row.firstName),
      l = str(row.last_name ?? row.lastName);
    if (f || l) names.push(normalize(f + " " + l));
    if (names.some((name) => name !== expected)) return;
    const domains = [row.company_domain, row.domain, row.companyDomain].map(str).filter(Boolean);
    if (domains.some((host) => !sameCompany(toDomain(host), domain))) return;
    if (field === "phone") {
      if (!domains.length || !names.length) return;
      for (const k of ["mobile", "phone", "phone_number", "mobile_phone", "mobile_number", "tel"]) {
        const phone = str(row[k]).replace(/[(). -]/g, "");
        if (/^\+?[1-9]\d{7,14}$/.test(phone)) candidates.add(phone);
      }
    } else {
      for (const k of ["email", "work_email", "email_address", "workEmail"]) {
        const email = str(row[k]).toLowerCase();
        if (!isEmail(email) || !sameCompany(email.split("@")[1], domain)) continue;
        const local = email.split("@")[0].replace(/[._-]/g, "");
        if (names.length || local === normalize(first + last)) candidates.add(email);
      }
    }
  };
  visit(raw);
  return seen <= 250 && candidates.size === 1 ? [...candidates][0] : undefined;
}

function splitName(name?: string | null): { first?: string; last?: string } {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return {};
  if (parts.length === 1) return { first: parts[0] };
  return { first: parts[0], last: parts[parts.length - 1] };
}

function toDomain(c?: string | null): string | undefined {
  if (!c) return undefined;
  try {
    return new URL(c.startsWith("http") ? c : `https://${c}`).hostname.replace(/^www\./, "");
  } catch {
    if (/^[\w-]+\.[\w.-]+$/.test(c.trim()))
      return c
        .trim()
        .toLowerCase()
        .replace(/^www\./, "");
    return undefined;
  }
}

// True when two hosts belong to the same company domain: equal, or one is a
// subdomain of the other. Used to FORCE company fit on emails. There is no
// "last two labels" fallback: under a two-part suffix (acme.co.uk vs
// globex.co.uk) it called two different companies the same one.
export function sameCompany(a?: string, b?: string): boolean {
  if (!a || !b) return false;
  const x = a.toLowerCase().replace(/^www\./, "");
  const y = b.toLowerCase().replace(/^www\./, "");
  return x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`);
}

// Strict person-identity match: we only accept an Explorium prospect whose first
// AND last name match the contact we're enriching.
function nameMatches(
  p: { first_name?: string; last_name?: string; full_name?: string },
  first: string,
  last: string,
): boolean {
  const expected = normalize(first + " " + last);
  const names = [p.full_name].filter(Boolean).map((v) => normalize(v!));
  if (p.first_name || p.last_name) names.push(normalize((p.first_name ?? "") + " " + (p.last_name ?? "")));
  return names.length > 0 && names.every((v) => v === expected);
}

async function exploriumPerson(domain: string, first: string, last: string) {
  const people = await getPeopleAtCompany(domain, { limit: 25, hasEmail: false });
  const matches = people.filter((p) => nameMatches(p, first, last));
  return matches.length === 1 ? matches[0] : null;
}

/**
 * Find and save one missing field on a contact. Throws OpError (with an HTTP
 * status) on the various "can't proceed" cases so REST and MCP map identically.
 */
export async function enrichContactField(
  userId: string,
  contactId: string,
  field: Field,
): Promise<EnrichContactResult> {
  const contact = await prisma.contact.findUnique({
    where: { id: contactId },
    include: { entity: { select: { domain: true, website: true, name: true } } },
  });
  if (!contact || contact.userId !== userId) throw new OpError("Contact not found", 404);
  if (contact[field]) return { contact, message: `${field} already set.` };

  const linked = [contact.website, contact.entity?.website, contact.entity?.domain]
    .map(toDomain)
    .filter((x): x is string => !!x);
  if (linked.some((host) => FREEMAIL.has(host) || !sameCompany(linked[0], host)))
    throw new OpError(
      "Confirm the employer domain before searching. The contact and company records disagree.",
      409,
    );

  // Gate before any paid provider call (a found value debits the same action
  // after success; an out-of-credits user is blocked here, not after the spend).
  return withCredits(userId, field, async (pay) => {
    let value: string | null = null;
    let via: string | undefined;
    let emailStatus: "verified" | "unknown" | undefined;
    // Tracks whether a provider actually errored (rate-limited / out of credits /
    // down) vs simply returned no data, so we can tell the user the difference.
    let providerError = false;

    if (field === "linkedin") {
      const { first, last } = splitName(contact.name);
      const linkedinDomain =
        toDomain(contact.website) || toDomain(contact.entity?.website) || toDomain(contact.entity?.domain);

      if (!isExaConfigured() && !isExploriumConfigured())
        throw new OpError("No LinkedIn finder configured (set EXA_API_KEY or EXPLORIUM_API_KEY).", 501);
      if (!contact.name) throw new OpError("Add a name first to find a LinkedIn profile.", 400);

      if (isExaConfigured()) {
        try {
          const url = await exaFindLinkedIn(contact.name, {
            company: contact.company ?? contact.entity?.name ?? undefined,
            title: contact.title ?? undefined,
            location: contact.location ?? undefined,
          });
          if (url && /linkedin\.com\/(in|company)\//i.test(url)) {
            value = url;
            via = "exa";
          }
        } catch (e) {
          console.warn("[enrich] exa linkedin failed", e);
          providerError = true;
        }
      }
      if (!value && isExploriumConfigured() && first && last && linkedinDomain) {
        try {
          const person = await exploriumPerson(linkedinDomain, first, last);
          if (person?.linkedin && /linkedin\.com\/(in|company)\//i.test(person.linkedin)) {
            value = person.linkedin;
            via = "explorium";
          }
        } catch (e) {
          console.warn("[enrich] explorium linkedin failed", e);
          providerError = true;
        }
      }
    } else {
      if (!isPipe0Configured() && !isExploriumConfigured() && !isEmailWaterfallConfigured())
        throw new OpError(
          "No contact-info finder configured (set PIPE0_API_KEY, EXPLORIUM_API_KEY, or an email-waterfall key).",
          501,
        );

      const { first, last } = splitName(contact.name);
      // The company domain must come from a STRONG source - never guessed from a
      // free-text company name.
      const emailDomain = contact.email?.includes("@")
        ? contact.email.split("@")[1]?.toLowerCase()
        : undefined;
      const domain =
        toDomain(contact.website) ||
        toDomain(contact.entity?.website) ||
        toDomain(contact.entity?.domain) ||
        (emailDomain && !FREEMAIL.has(emailDomain) ? emailDomain : undefined);

      if (!first || !last) throw new OpError("Add the contact's full name to enrich contact info.", 400);
      if (!domain)
        throw new OpError(
          "Link this contact to a company (or add a work email/website) first - we won't guess the company.",
          400,
        );

      if (field === "email") {
        // Resale-safe waterfall first (Anymailfinder -> Findymail, Bouncer-verified).
        if (isEmailWaterfallConfigured()) {
          try {
            const w = await findVerifiedEmail({ fullName: `${first} ${last}`, domain });
            if (w && isEmail(w.email) && sameCompany(w.email.split("@")[1], domain)) {
              value = w.email;
              via = w.via;
              emailStatus = w.emailStatus;
            }
          } catch (e) {
            console.warn("[enrich] email waterfall failed", e);
            providerError = true;
          }
        }
        if (!value && isPipe0Configured()) {
          try {
            const e = matchedValue(
              await findWorkEmail(first, last, domain, contact.company ?? undefined),
              first,
              last,
              domain,
              "email",
            );
            if (isEmail(e) && sameCompany(e.split("@")[1], domain)) {
              value = e;
              via = "pipe0";
            }
          } catch (e) {
            console.warn("[enrich] pipe0 email failed", e);
            providerError = true;
          }
        }
        if (!value && isExploriumConfigured()) {
          try {
            const person = await exploriumPerson(domain, first, last);
            const e = person?.email;
            if (isEmail(e) && sameCompany(e.split("@")[1], domain)) {
              value = e;
              via = "explorium";
            }
          } catch (e) {
            console.warn("[enrich] explorium email failed", e);
            providerError = true;
          }
        }
      } else {
        // Phone: company-scoped to this exact person. Pipe0, then Explorium.
        if (isPipe0Configured()) {
          try {
            const resp = await findMobile(first, last, domain, contact.company ?? undefined);
            const phone = matchedValue(resp, first, last, domain, "phone");
            if (phone) {
              value = phone;
              via = "pipe0";
            }
          } catch (e) {
            console.warn("[enrich] pipe0 phone failed", e);
            providerError = true;
          }
        }
        if (!value && isExploriumConfigured()) {
          try {
            const person = await exploriumPerson(domain, first, last);
            if (person?.phone) {
              value = person.phone;
              via = "explorium";
            }
          } catch (e) {
            console.warn("[enrich] explorium phone failed", e);
            providerError = true;
          }
        }
      }
    }

    if (!value) {
      if (providerError) {
        throw new OpError(
          `Couldn't complete ${field} enrichment - a provider is unavailable (rate-limited or out of credits). Try again shortly.`,
          502,
        );
      }
      throw new OpError(`Couldn't find a ${field} for this contact.`, 404);
    }

    // The new email and the contact's event commit together (Admetos ADR 0060).
    const updated = await withEvents(
      (tx) =>
        tx.contact.update({
          where: {
            id: contactId,
            userId,
            updatedAt: contact.updatedAt,
            [field]: contact[field],
            ...(contact.entityId
              ? {
                  entity: {
                    is: {
                      id: contact.entityId,
                      userId,
                      domain: contact.entity?.domain,
                      website: contact.entity?.website,
                    },
                  },
                }
              : {}),
          },
          data: {
            [field]: value,
            // Deliverability of a found email (Card 0020): "verified" only when
            // the waterfall's verifier said so; every other finder is unknown
            // until verified, and the send gate never sends to unknown.
            ...(field === "email"
              ? { emailStatus: emailStatus ?? "unknown", emailCheckedAt: new Date() }
              : {}),
            ...(contact.status === "NEW" ? { status: "ENRICHED" } : {}),
          },
        }),
      async (tx, _contact, cfg) => {
        if (field === "email") await queueContactEvent(tx, cfg, contactId, "contact.updated");
      },
      prisma,
    );

    // Debit only on a hit (the not-found paths above throw before this point);
    // a miss never costs credits.
    await pay({ ref: contactId });

    // Record provenance for the field we just filled (best-effort, never throws).
    await recordProvenance({
      recordType: "contact",
      recordId: contactId,
      field,
      source: via ?? "unknown",
      confidence: CONFIDENCE[(via ?? "") as keyof typeof CONFIDENCE] ?? 80,
      value,
    });

    return { contact: updated, via, value };
  });
}
