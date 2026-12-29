// Team-page people and email pattern operations (userId first, OpError on
// refusal). Shared by REST, MCP and the in-app agent.
//
// Accuracy rule: a person becomes a contact only when they are named on THIS
// company's own domain (every page we read must land on it, redirects
// included). Addresses are only attached when they unambiguously belong to
// that person; guesses never go into Contact.email (see email-status.ts).

import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { queueContactEvent, withEvents } from "@/lib/admetos/outbox";
import { checkCreationBudget } from "@/lib/creation-guard";
import { isSuppressed } from "@/lib/outreach/suppression";
import { recordProvenance, CONFIDENCE } from "@/lib/provenance";
import { safeGet } from "@/lib/prospecting/fetch";
import { foldName, onDomain, toDomain } from "@/lib/prospecting/html";
import {
  EMAIL_PATTERNS,
  genericInbox,
  guessAddress,
  harvestEmails,
  learnPattern,
  publishedAddressFor,
  splitPersonName,
  type EmailPattern,
  type PersonName,
} from "@/lib/prospecting/email-pattern";
import { DEFAULT_ICP_TITLES, extractPeople, findTeamLinks, pickDecisionMakers, type SitePerson } from "@/lib/prospecting/team-page";

const MAX_DECISION_MAKERS = 2;

function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? { ...(v as Record<string, unknown>) } : {};
}

export function entityDomain(entity: { domain?: string | null; website?: string | null }): string | null {
  return toDomain(entity.domain) ?? toDomain(entity.website);
}

/** Names of people we know at a company: people seen on its site plus its contacts. */
function knownPeople(enrichment: unknown, contacts: { name: string | null }[]): PersonName[] {
  const out: PersonName[] = [];
  const site = asObject(enrichment).sitePeople;
  if (Array.isArray(site)) {
    for (const p of site) {
      const n = p && typeof p === "object" && typeof (p as { name?: unknown }).name === "string" ? splitPersonName((p as { name: string }).name) : null;
      if (n) out.push(n);
    }
  }
  for (const c of contacts) {
    const n = c.name ? splitPersonName(c.name) : null;
    if (n) out.push(n);
  }
  return out;
}

export interface SiteScan {
  status: "ok" | "challenged" | "unreachable" | "off_domain";
  pages: string[];
  people: (SitePerson & { page: string })[];
  emails: string[];
}

/** Read the homepage and up to 6 team/about pages on the company's own domain. */
export async function scanSite(domain: string, companyName: string | null): Promise<SiteScan> {
  const home = await safeGet(`https://${domain}/`);
  if (!home.ok) return { status: home.reason === "challenged" ? "challenged" : "unreachable", pages: [], people: [], emails: [] };
  if (!onDomain(new URL(home.url).hostname, domain)) return { status: "off_domain", pages: [], people: [], emails: [] };

  const pages = [{ url: home.url, html: home.body }];
  for (const link of findTeamLinks(home.body, home.url, domain)) {
    const page = await safeGet(link);
    if (page.ok && onDomain(new URL(page.url).hostname, domain)) pages.push({ url: page.url, html: page.body });
  }

  const people = new Map<string, SitePerson & { page: string }>();
  const emails = new Set<string>();
  for (const p of pages) {
    for (const person of extractPeople(p.html, { domain, companyName })) {
      const key = person.name.toLowerCase();
      const prev = people.get(key);
      if (!prev || (!prev.title && person.title)) people.set(key, { ...person, page: p.url });
    }
    for (const e of harvestEmails(p.html, domain)) emails.add(e);
  }
  return { status: "ok", pages: pages.map((p) => p.url), people: [...people.values()], emails: [...emails] };
}

/**
 * Find the people who run a company from its own site, learn its address
 * format, and add up to two decision makers as contacts (source "site:team").
 * Falls back to a published role inbox ("Team at <Company>") when no person
 * can be found. Free: no paid provider is called.
 */
export async function findTeam(userId: string, entityId: string, opts: { titles?: string[] } = {}) {
  const entity = await prisma.entity.findUnique({
    where: { id: entityId },
    select: { id: true, userId: true, name: true, domain: true, website: true, emailPattern: true, enrichment: true, contacts: { select: { id: true, name: true, email: true, source: true } } },
  });
  if (!entity || entity.userId !== userId) throw new OpError("Entity not found", 404);
  const domain = entityDomain(entity);
  if (!domain) throw new OpError("This company has no website or domain to read.", 400);

  const scan = await scanSite(domain, entity.name);
  if (scan.status !== "ok") {
    const why = { challenged: "The site showed a bot check, so we could not read it.", unreachable: "The site could not be reached.", off_domain: "The site redirects to a different domain, so its people can't be attributed to this company." }[scan.status];
    return { entityId, status: scan.status, message: why, pagesScanned: 0, people: [], pattern: entity.emailPattern, created: [] };
  }

  const peopleNames = scan.people.map((p) => splitPersonName(p.name)).filter((p): p is PersonName => Boolean(p));
  const learned = learnPattern(scan.emails, peopleNames);
  const pattern = (learned?.pattern ?? entity.emailPattern ?? null) as EmailPattern | null;

  const enrichment = asObject(entity.enrichment);
  enrichment.sitePeople = scan.people.slice(0, 30).map((p) => ({ name: p.name, title: p.title, source: p.source, page: p.page }));
  enrichment.siteEmails = scan.emails.slice(0, 20);
  enrichment.siteTeamAt = new Date().toISOString();
  await prisma.entity.update({
    where: { id: entityId },
    data: { enrichment: enrichment as Prisma.InputJsonValue, ...(learned ? { emailPattern: learned.pattern } : {}) },
  });
  if (learned) {
    await recordProvenance({ recordType: "entity", recordId: entityId, field: "emailPattern", source: "derived", confidence: CONFIDENCE.derived, value: `${learned.pattern} (${learned.evidence.map((e) => e.address).join(", ")})` });
  }

  const budget = await checkCreationBudget(userId);
  const existingNames = new Set(entity.contacts.map((c) => (c.name ? foldName(c.name) : "")).filter(Boolean));
  const existingEmails = new Set(entity.contacts.map((c) => c.email?.toLowerCase()).filter(Boolean));
  const slots = Math.max(0, MAX_DECISION_MAKERS - entity.contacts.filter((c) => c.source === "site:team").length);
  const colleagues = [...peopleNames, ...knownPeople(null, entity.contacts)];
  const created: { id: string; name: string | null; title: string | null; email: string | null; emailStatus: string | null; generic?: boolean }[] = [];

  const picks = pickDecisionMakers(scan.people, opts.titles?.length ? opts.titles : DEFAULT_ICP_TITLES, MAX_DECISION_MAKERS)
    .filter((p) => !existingNames.has(foldName(p.name)))
    .slice(0, slots);

  if (budget.ok) {
    for (const p of picks) {
      const person = splitPersonName(p.name);
      if (!person) continue;
      let email: string | null = publishedAddressFor(person, scan.emails, peopleNames);
      if (email && (existingEmails.has(email) || (await isSuppressed(userId, email)).suppressed)) email = null;
      const guess = !email && pattern ? guessAddress(pattern, person, colleagues, domain) : null;
      const guessOk = guess && !(await isSuppressed(userId, guess)).suppressed ? guess : null;
      const contactEnrichment: Record<string, unknown> = { siteTeam: { page: p.page, evidence: p.evidence, source: p.source, matched: p.matched } };
      if (guessOk) contactEnrichment.emailGuess = { address: guessOk, pattern, guessedAt: new Date().toISOString() };
      const row = await withEvents(
        (tx) =>
          tx.contact.create({
            data: {
              userId,
              entityId,
              name: p.name,
              title: p.title,
              company: entity.name,
              website: entity.website ?? `https://${domain}`,
              email,
              emailStatus: email ? "unknown" : guessOk ? "guess" : null,
              source: "site:team",
              enrichment: contactEnrichment as Prisma.InputJsonValue,
            },
            select: { id: true, name: true, title: true, email: true, emailStatus: true },
          }),
        (tx, c, cfg) => queueContactEvent(tx, cfg, c.id, "contact.created"),
        prisma,
      );
      created.push(row);
      if (email) await recordProvenance({ recordType: "contact", recordId: row.id, field: "email", source: "derived", confidence: CONFIDENCE.derived, value: email });
    }

    // No decision maker at all: fall back to a published role inbox.
    if (picks.length === 0 && created.length === 0 && entity.contacts.length === 0) {
      const inbox = genericInbox(scan.emails);
      if (inbox && !existingEmails.has(inbox) && !(await isSuppressed(userId, inbox)).suppressed) {
        const row = await withEvents(
          (tx) =>
            tx.contact.create({
              data: {
                userId,
                entityId,
                name: `Team at ${entity.name}`,
                company: entity.name,
                website: entity.website ?? `https://${domain}`,
                email: inbox,
                emailStatus: "unknown",
                source: "site:team",
                enrichment: { generic: true, siteTeam: { page: scan.pages[0] } } as Prisma.InputJsonValue,
              },
              select: { id: true, name: true, title: true, email: true, emailStatus: true },
            }),
          (tx, c, cfg) => queueContactEvent(tx, cfg, c.id, "contact.created"),
          prisma,
        );
        created.push({ ...row, generic: true });
      }
    }
  }

  const { recomputeFit } = await import("@/lib/prospecting/fit-score");
  const fit = await recomputeFit(userId, entityId).catch(() => null);

  return {
    entityId,
    status: "ok" as const,
    fitScore: fit?.fitScore ?? null,
    pagesScanned: scan.pages.length,
    people: scan.people.map((p) => ({ name: p.name, title: p.title, source: p.source, page: p.page })),
    emailsFound: scan.emails.length,
    pattern,
    patternEvidence: learned?.evidence.map((e) => e.address) ?? [],
    created,
    ...(budget.ok ? {} : { message: "Creation limit reached for now; no contacts were added. Try again in a few minutes." }),
  };
}

/**
 * Guess a contact's address from its company's learned format. Stores the
 * guess in enrichment.emailGuess with emailStatus "guess" (never sent until
 * verified). No network call.
 */
export async function guessEmail(userId: string, contactId: string) {
  const contact = await prisma.contact.findUnique({
    where: { id: contactId },
    select: {
      id: true, userId: true, name: true, email: true, enrichment: true,
      entity: { select: { id: true, name: true, domain: true, website: true, emailPattern: true, enrichment: true, contacts: { select: { id: true, name: true } } } },
    },
  });
  if (!contact || contact.userId !== userId) throw new OpError("Contact not found", 404);
  if (contact.email) return { contactId, guessed: false, message: "This contact already has an email.", email: contact.email };
  if (!contact.entity) throw new OpError("Link this contact to a company first: we only guess from the company's own address format.", 400);
  const domain = entityDomain(contact.entity);
  if (!domain) throw new OpError("The company has no domain.", 400);
  const pattern = contact.entity.emailPattern as EmailPattern | null;
  if (!pattern || !(EMAIL_PATTERNS as readonly string[]).includes(pattern)) {
    throw new OpError("No address format learned for this company yet. Run find_team on the company first.", 404);
  }
  const person = contact.name ? splitPersonName(contact.name) : null;
  if (!person) throw new OpError("Add the contact's name first.", 400);
  const colleagues = knownPeople(contact.entity.enrichment, contact.entity.contacts.filter((c) => c.id !== contactId));
  const address = guessAddress(pattern, person, colleagues, domain);
  if (!address) {
    throw new OpError(
      `Can't guess safely: the "${pattern}" format needs a part of the name we don't have, or another person at ${contact.entity.name} would have the same address.`,
      409,
    );
  }
  if ((await isSuppressed(userId, address)).suppressed) throw new OpError("That address is on your never-email list.", 409);

  const enrichment = asObject(contact.enrichment);
  enrichment.emailGuess = { address, pattern, guessedAt: new Date().toISOString() };
  await prisma.contact.update({ where: { id: contactId }, data: { emailStatus: "guess", enrichment: enrichment as Prisma.InputJsonValue } });
  return { contactId, guessed: true, address, pattern, emailStatus: "guess", note: "Stored as a guess, not as the contact's email. It is never sent to until verify_email confirms it." };
}
