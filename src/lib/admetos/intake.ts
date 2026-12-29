/**
 * A TellMe response becomes a Scalar contact.
 *
 * TellMe publishes com.admetos.tellme.response.submitted for every response;
 * it carries a `respondent` block ({ name?, email, company? }) only when the
 * form allows sharing with connected apps AND the respondent agreed. Without
 * that block there is nothing to do.
 *
 * The enrichment accuracy rule (AGENTS.md) governs every step: a respondent
 * is attached to an existing contact only when the work email matches AND
 * nothing on record contradicts the name or the company. Any doubt, including
 * two plausible matches, creates a new contact: a duplicate is fixable, a
 * stranger's answers on someone else's record is not. A name is never looked
 * up on its own. Existing values are never overwritten; a merge only fills
 * what is empty.
 *
 * Idempotent twice over, in one transaction: the bus event id is recorded per
 * org (a redelivery is a no-op), and the response URN is recorded as the
 * contact's `from` link, unique per account (the same response can never make
 * a second contact, whatever event carried it).
 */

import type { Prisma, PrismaClient } from "@/generated/prisma/client";

import type { BusConfig, InboundEnvelope } from "./bus";
import { linkResponse, responseGrant } from "./attribution";
import { contactEnvelope, writeOutbox } from "./outbox";
import { ACCOUNTS_SIGNING_KEY_RETIRED, MEMBER_EVENT_TYPES } from "./members";
import { OBJECT_URN_PATTERN } from "./objects";

export const TELLME_RESPONSE_SUBMITTED = "com.admetos.tellme.response.submitted";
export const GLOVE_ACTIVITY = "com.admetos.glove.crm.activity";
/** What Scalar subscribes to, one subscription per type. */
export const CONSUMED_EVENT_TYPES = [TELLME_RESPONSE_SUBMITTED, ...MEMBER_EVENT_TYPES, ACCOUNTS_SIGNING_KEY_RETIRED, GLOVE_ACTIVITY] as const;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface Respondent {
  email: string;
  name?: string;
  company?: string;
}

export interface Intake {
  responseUrn: string;
  responseTitle: string | null;
  respondent: Respondent;
}

function text(v: unknown, max: number): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : undefined;
}

/** What a response.submitted event asks of Scalar. Null: acknowledge, do nothing. */
export function readIntake(e: InboundEnvelope): Intake | null {
  if (e.type !== TELLME_RESPONSE_SUBMITTED || !e.subject) return null;
  const m = OBJECT_URN_PATTERN.exec(e.subject);
  if (!m || m[1] !== "tellme" || m[2] !== "response") return null;
  const r = e.data.respondent;
  if (!r || typeof r !== "object" || Array.isArray(r)) return null;
  const raw = r as Record<string, unknown>;
  const email = text(raw.email, 254)?.toLowerCase();
  if (!email || !EMAIL.test(email)) return null;
  const name = text(raw.name, 200);
  const company = text(raw.company, 200);
  const obj = e.data.object as Record<string, unknown> | undefined;
  return {
    responseUrn: e.subject,
    responseTitle: text(obj?.title, 200) ?? null,
    respondent: { email, ...(name ? { name } : {}), ...(company ? { company } : {}) },
  };
}

// ── Identity ────────────────────────────────────────────────────────────

/** Case, accents, punctuation and spacing do not make two names different. */
export function normalizeName(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N} ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const COMPANY_SUFFIX = /\b(inc|incorporated|llc|ltd|limited|corp|corporation|co|company|gmbh|ag|sa|sas|bv|plc|pty)\b/g;

export function normalizeCompany(s: string): string {
  return normalizeName(s).replace(COMPANY_SUFFIX, "").replace(/\s+/g, " ").trim();
}

export interface Candidate {
  id: string;
  name: string | null;
  company: string | null;
}

/** Nothing on record contradicts the respondent. Absence is not a contradiction; a different value is. */
export function sameIdentity(c: Candidate, r: Respondent): boolean {
  if (c.name?.trim() && r.name && normalizeName(c.name) !== normalizeName(r.name)) return false;
  if (c.company?.trim() && r.company && normalizeCompany(c.company) !== normalizeCompany(r.company)) return false;
  return true;
}

/** Email is scoped by the database query. Credit requires a complete,
 * unambiguous identity even where ordinary form intake can still proceed. */
export function confirmedResponseIdentity(r: Respondent, candidates: readonly Candidate[]): boolean {
  const name = normalizeName(r.name ?? "");
  const company = normalizeCompany(r.company ?? "");
  if (!name || !company || !EMAIL.test(r.email)) return false;
  if (candidates.length === 0) return true;
  return candidates.length === 1 && normalizeName(candidates[0].name ?? "") === name
    && normalizeCompany(candidates[0].company ?? "") === company;
}

export type Plan =
  | { kind: "create"; data: { email: string; name: string | null; company: string | null } }
  | { kind: "merge"; contactId: string; patch: { name?: string; company?: string } };

/**
 * Candidates are the account's contacts with the respondent's email. Exactly
 * one that nothing contradicts is a merge; zero or several is a new contact.
 */
export function planContact(r: Respondent, candidates: readonly Candidate[]): Plan {
  const fits = candidates.filter((c) => sameIdentity(c, r));
  if (fits.length !== 1) {
    return { kind: "create", data: { email: r.email, name: r.name ?? null, company: r.company ?? null } };
  }
  const c = fits[0]!;
  const patch: { name?: string; company?: string } = {};
  if (!c.name?.trim() && r.name) patch.name = r.name;
  if (!c.company?.trim() && r.company) patch.company = r.company;
  return { kind: "merge", contactId: c.id, patch };
}

// ── Applying it ─────────────────────────────────────────────────────────

export type IntakeResult =
  | { status: "ignored" }
  | { status: "duplicate" }
  | { status: "created" | "merged"; contactId: string };

function isUniqueViolation(e: unknown): boolean {
  return Boolean(e && typeof e === "object" && (e as { code?: unknown }).code === "P2002");
}

/**
 * Apply one verified event for one account (the workspace mapped to its org).
 * The dedupe rows, the contact, its `from` link and the contact's own event
 * in the outbox commit together or not at all.
 */
export async function applyInboundEvent(
  db: PrismaClient,
  cfg: BusConfig,
  e: InboundEnvelope,
  tenantId: string,
): Promise<IntakeResult> {
  const intake = readIntake(e);
  try {
    return await db.$transaction(async (tx: Prisma.TransactionClient) => {
      const seen = await tx.admetosInboundEvent.findUnique({ where: { orgId_eventId: { orgId: e.orgid, eventId: e.id } } });
      if (seen) return { status: "duplicate" } as const;
      await tx.admetosInboundEvent.create({ data: { orgId: e.orgid, eventId: e.id, type: e.type } });
      if (!intake) return { status: "ignored" } as const;

      const already = await tx.admetosLink.findUnique({
        where: { userId_recordType_rel_urn: { userId: tenantId, recordType: "contact", rel: "from", urn: intake.responseUrn } },
      });
      if (already) return { status: "duplicate" } as const;

      const candidates = await tx.contact.findMany({
        where: { userId: tenantId, email: { equals: intake.respondent.email, mode: "insensitive" } },
        select: { id: true, name: true, company: true },
        take: 10,
      });
      const plan = planContact(intake.respondent, candidates);
      const canAttribute = responseGrant(e) && confirmedResponseIdentity(intake.respondent, candidates);
      let contactId: string;
      if (plan.kind === "create") {
        const created = await tx.contact.create({
          data: { userId: tenantId, ...plan.data, source: "tellme", tags: [] },
          select: { id: true },
        });
        contactId = created.id;
      } else {
        contactId = plan.contactId;
        // Touch updatedAt even with nothing to fill: the contact gained a link.
        await tx.contact.update({ where: { id: contactId }, data: { ...plan.patch, updatedAt: new Date() } });
      }
      await tx.admetosLink.create({
        data: {
          userId: tenantId,
          recordType: "contact",
          recordId: contactId,
          rel: "from",
          urn: intake.responseUrn,
          is: "document",
          title: intake.responseTitle,
        },
      });
      const envelope = await contactEnvelope(
        tx,
        cfg,
        contactId,
        plan.kind === "create" ? "contact.created" : "contact.updated",
        e,
      );
      if (envelope) await writeOutbox(tx, envelope);
      if (canAttribute) await linkResponse(tx, cfg, e, tenantId, contactId);
      return { status: plan.kind === "create" ? "created" : "merged", contactId } as const;
    });
  } catch (err) {
    // A concurrent delivery of the same event or response won the race.
    if (isUniqueViolation(err)) return { status: "duplicate" };
    throw err;
  }
}
