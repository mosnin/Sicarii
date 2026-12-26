import type { Prisma } from "@/generated/prisma/client";
import { normalize, type candidates } from "./candidates";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { busConfig } from "@/lib/admetos/bus";
import { queueContactEvent } from "@/lib/admetos/outbox";
import { readMatches } from "./research-execution";
import { authorizedOrg, ticket, type ResearchCaller } from "./research-ledger";

export const acceptMatch = ticket
  .extend({ position: z.number().int().min(0).max(19), confirmed: z.literal(true) })
  .strict();

type Preview = ReturnType<typeof candidates>;
async function decorate(
  tx: Prisma.TransactionClient,
  c: ResearchCaller,
  preview: Preview,
  previous: { position: number; contactId: string }[],
) {
  const emails = preview.people.flatMap((p) => (p.email ? [p.email] : []));
  const domains = [...new Set(preview.people.map((p) => p.domain))];
  const [contacts, rules] = await Promise.all([
    tx.contact.findMany({
      where: { userId: c.userId, email: { in: emails, mode: "insensitive" } },
      select: { id: true, email: true, name: true, website: true },
      take: 101,
    }),
    tx.suppression.findMany({
      where: {
        userId: c.userId,
        undoneAt: null,
        OR: [
          { kind: "EMAIL", value: { in: emails } },
          { kind: "DOMAIN", value: { in: domains } },
        ],
      },
      select: { value: true },
    }),
  ]);
  const blocked = new Set(rules.map((r) => r.value));
  const imports: { position: number; contactId: string }[] = [];
  const unavailable: { position: number; reason: string }[] = [];
  // Keep stable positions. Never turn a later row into the target of an
  // earlier approval when suppression or deletion changes the visible set.
  const people = preview.people.map((p, position) => {
    if (blocked.has(p.domain) || (p.email && blocked.has(p.email))) {
      unavailable.push({ position, reason: "Suppressed" });
      return { name: "Contact withheld", domain: "", title: "" };
    }
    const matches = contacts.filter((v) => v.email?.toLowerCase() === p.email);
    const found = matches[0];
    const old = previous.find((v) => v.position === position);
    let aligned = !found?.website;
    if (found?.website) {
      try {
        aligned =
          new URL(
            found.website.includes("://") ? found.website : "https://" + found.website,
          ).hostname.replace(/^www\./, "") === p.domain;
      } catch {
        aligned = false;
      }
    }
    if (
      contacts.length <= 100 &&
      matches.length === 1 &&
      p.email &&
      aligned &&
      found.name &&
      normalize(found.name) === normalize(p.name) &&
      (!old || old.contactId === found.id)
    )
      imports.push({ position, contactId: found.id });
    else if (old || matches.length || contacts.length > 100)
      unavailable.push({ position, reason: old ? "Previously imported" : "Check identity in People" });
    return p;
  });
  return { ...preview, people, imports, unavailable };
}

export function annotate(c: ResearchCaller, preview: Preview) {
  return prisma.$transaction(async (tx) => {
    await authorizedOrg(tx, c, true);
    const previous = preview.operationId
      ? await tx.salesResearchImport.findMany({
          where: { requestId: preview.operationId, request: { userId: c.userId } },
          select: { position: true, contactId: true },
        })
      : [];
    return decorate(tx, c, preview, previous);
  });
}

export async function review(c: ResearchCaller, id: string) {
  return prisma.$transaction(async (tx) => {
    const orgId = await authorizedOrg(tx, c, true);
    const row = await tx.salesResearchRequest.findFirst({
      where: { userId: c.userId, orgId, id, state: "settled" },
      include: { imports: { select: { position: true, contactId: true } } },
    });
    const value = row && readMatches(row);
    if (!value) throw new OpError("No active review is available for this request.", 404);
    return decorate(tx, c, value.preview, row.imports);
  });
}

// The browser supplies the position and ticket, never the CRM fields. An
// operator can create a new contact. This route cannot overwrite a record,
// enroll a person or grant permission for outreach.
export async function accept(c: ResearchCaller, input: z.infer<typeof acceptMatch>) {
  const { id, position } = acceptMatch.parse(input);
  return prisma.$transaction(async (tx) => {
    const orgId = await authorizedOrg(tx, c, true);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"scalar:import:" + c.userId},0))`;
    const row = await tx.salesResearchRequest.findFirst({
      where: { userId: c.userId, orgId, id, state: "settled" },
    });
    if (!row) throw new OpError("Review unavailable.", 404);
    const imported = await tx.salesResearchImport.findUnique({
      where: { requestId_position: { requestId: id, position } },
    });
    if (imported) {
      const contact = await tx.contact.findFirst({
        where: { userId: c.userId, id: imported.contactId },
        select: { id: true },
      });
      if (!contact) throw new OpError("Previously saved contact was removed.", 409);
      return { contactId: contact.id, replayed: true };
    }
    const match = readMatches(row)?.preview.people[position];
    if (!match || !match.name.trim().includes(" ") || !match.email?.endsWith("@" + match.domain))
      throw new OpError("A reviewed full name, employer and matching work email are required.", 409);
    const suppression = await tx.suppression.findFirst({
      where: {
        userId: c.userId,
        undoneAt: null,
        OR: [
          { kind: "EMAIL", value: match.email },
          { kind: "DOMAIN", value: match.domain },
        ],
      },
      select: { id: true },
    });
    if (suppression) throw new OpError("Contact or domain is suppressed.", 409);
    const existing = await tx.contact.findFirst({
      where: { userId: c.userId, email: { equals: match.email, mode: "insensitive" } },
      select: { id: true },
    });
    if (existing)
      throw new OpError("A contact already uses this address. Review the existing contact in People.", 409);
    const contact = await tx.contact.create({
      data: {
        userId: c.userId,
        name: match.name,
        email: match.email,
        website: "https://" + match.domain,
        title: match.title || null,
        tags: ["Treg"],
        source: "treg",
      },
      select: { id: true },
    });
    await tx.salesResearchImport.create({
      data: { requestId: id, position, actorId: c.actor, contactId: contact.id },
    });
    // CRM history and the research ticket are committed with the contact.
    // An employer assertion does not verify mailbox deliverability.
    await tx.fieldProvenance.createMany({
      data: ["name", "email", "website", ...(match.title ? ["title"] : [])].map((field) => ({
        recordType: "contact",
        recordId: contact.id,
        source: "treg",
        field,
        retrievedAt: row.createdAt,
        verifiedAt: field === "name" || field === "website" ? new Date() : null,
      })),
    });
    await tx.activity.create({
      data: {
        userId: c.userId,
        contactId: contact.id,
        kind: "note",
        actorId: c.actor.slice("human:".length),
        actorLabel: "Workspace admin",
        body:
          "Reviewed the name and employer from Treg. Admetos receipt " +
          row.receiptId +
          ". Outreach permission was not granted.",
      },
    });
    const cfg = busConfig();
    if (cfg) await queueContactEvent(tx, cfg, contact.id, "contact.created");
    return { contactId: contact.id, replayed: false };
  });
}
