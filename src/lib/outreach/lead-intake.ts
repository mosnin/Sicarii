import { prisma } from "@/lib/prisma";
import { queueContactEvent, withEvents } from "@/lib/admetos/outbox";
import { OpError } from "@/lib/op-error";
import type { Contact, Prisma } from "@/generated/prisma/client";
import type { ParsedLead } from "./form-leads";
import { normalizeEmail } from "./suppression";

type Tx = Prisma.TransactionClient;
type Candidate = Pick<Contact, "id" | "name" | "company" | "email">;
type Evidence = Pick<ParsedLead, "email" | "name" | "company">;
const label = (s: string) => s.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ");

// An exact address can be reassigned or shared. Never pick the first of
// several contacts and never use an email to override contrary evidence.
export function matchesLead(contact: Candidate, lead: Evidence) {
  if (!contact.email || !lead.email || normalizeEmail(contact.email) !== normalizeEmail(lead.email))
    return false;
  for (const key of ["name", "company"] as const) {
    const left = contact[key],
      right = lead[key];
    if (left && right && label(left) !== label(right)) return false;
  }
  return true;
}

export async function candidates(tx: Tx, userId: string, email: string) {
  return tx.contact.findMany({
    where: { userId, email: { equals: email, mode: "insensitive" } },
    take: 2,
    select: { id: true, name: true, email: true, company: true, title: true },
  });
}

export function recordLead(
  userId: string,
  parsed: ParsedLead,
  formTool: string,
  source?: { id: string; mailboxId: string },
) {
  const { name, email, phone, company, message } = parsed;
  return withEvents(
    async (tx) => {
      if (source) {
        const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM scalar_outreach_messages WHERE id=${source.id} AND "userId"=${userId}
        AND "mailboxId"=${source.mailboxId} AND direction='INBOUND' FOR UPDATE`;
        if (!locked.length) throw new OpError("The form is no longer in this workspace.", 409);
        const previous = await tx.inboundLead.findFirst({
          where: { userId, sourceMessageId: source.id },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        });
        if (previous) return { lead: previous, created: false, newContact: null };
      }
      let contactId: string | null = null;
      let newContact: string | null = null;
      if (email) {
        // Concurrent imports of different submissions for the same recipient
        // must not both conclude they are creating the first record.
        const scope = JSON.stringify(["lead", userId, email]);
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope},0))`;
        const rows = await candidates(tx, userId, email);
        if (rows.length === 1 && matchesLead(rows[0], parsed)) contactId = rows[0].id;
        if (!rows.length) {
          const contact = await tx.contact.create({
            data: {
              userId,
              name,
              email,
              phone,
              company,
              source: source ? "form" : "manual",
              tags: [source ? "form-lead" : "lead"],
            },
            select: { id: true },
          });
          contactId = newContact = contact.id;
        }
      }
      const lead = await tx.inboundLead.create({
        data: {
          userId,
          contactId,
          formTool,
          name,
          email,
          phone,
          company,
          message,
          ...(source ? { fields: parsed.fields, sourceMessageId: source.id } : {}),
        },
      });
      return { lead, created: true, newContact };
    },
    async (tx, { newContact }, cfg) => {
      if (newContact) await queueContactEvent(tx, cfg, newContact, "contact.created");
    },
    prisma,
  );
}

export const LEAD_DRAFTS_PER_DAY = 50;

// Reserve the paid attempt, not the model result. A timed out writer may
// already have consumed credit. Never run a model inside a database lock.
export async function takeDraft(
  userId: string,
  input: { leadId: string; contactId: string; email: string; mailboxId?: string | null },
) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT id FROM outreach_settings WHERE "userId"=${userId} FOR UPDATE`;
      const now = new Date();
      const today = new Date(now);
      today.setUTCHours(0, 0, 0, 0);
      const lead = await tx.inboundLead.findFirst({
        where: {
          id: input.leadId,
          userId,
          contactId: input.contactId,
          status: "new",
          draftRequestedAt: null,
          email: { equals: input.email, mode: "insensitive" },
          answers: { none: {} },
        },
      });
      if (!lead?.email) return null;
      const contacts = await candidates(tx, userId, lead.email);
      const contact = contacts[0];
      if (contacts.length !== 1 || contact.id !== input.contactId || !matchesLead(contact, lead)) return null;
      const inbound = !!lead.sourceMessageId && lead.formTool !== "manual";
      if (inbound) {
        if (
          !input.mailboxId ||
          !(await tx.mailMessage.findFirst({
            where: {
              id: lead.sourceMessageId!,
              userId,
              mailboxId: input.mailboxId,
              direction: "INBOUND",
              receivedAt: { lte: now },
              OR: [{ senderDomainVerified: null }, { senderDomainVerified: true }],
            },
            select: { id: true },
          }))
        )
          return null;
      } else if (lead.sourceMessageId || lead.formTool !== "manual") return null;
      const taken = await tx.inboundLead.count({ where: { userId, draftRequestedAt: { gte: today } } });
      if (taken >= LEAD_DRAFTS_PER_DAY) return null;
      // Preserve the cap when upgrading in the middle of a UTC day.
      const former = await tx.outboundEmail.count({
        where: { userId, kind: "LEAD_ANSWER", leadId: null, createdAt: { gte: today } },
      });
      if (taken + former >= LEAD_DRAFTS_PER_DAY) return null;
      const saved = await tx.inboundLead.updateMany({
        where: { userId, id: lead.id, status: "new", draftRequestedAt: null },
        data: { draftRequestedAt: now },
      });
      return saved.count === 1 ? { contact, lead, inbound } : null;
    },
    { maxWait: 10000, timeout: 10000 },
  );
}
