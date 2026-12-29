/** A verified prospect or demo handoff from a connected Glove workspace.
 * Only the dedicated CRM event participates. The ordinary prospect and demo
 * events carry no grant, and neither path enrolls anyone in outreach. */
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import type { BusConfig, InboundEnvelope } from "./bus";
import { GLOVE_ACTIVITY, normalizeCompany, normalizeName } from "./intake";
import { parseUrn } from "./objects";
import { contactEnvelope, orgForTenant, writeOutbox } from "./outbox";

const label = z.string().trim().min(1).max(200)
  .refine((s) => !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(s) && !s.endsWith("…"));
const grant = {
  purpose: z.literal("crm_continuity_v1"),
  identity: z.string().regex(/^[0-9a-f]{64}$/),
  origin: z.enum(["linked", "reviewed"]),
  links: z.array(z.object({ rel: z.literal("about"), urn: z.string(), is: z.literal("person") }).strict()).max(1).default([]),
};
const payload = z.union([
  z.object({
    ...grant, activity: z.literal("prospect"),
    object: z.object({ is: z.literal("person"), title: label, email: z.email().max(254), org: label }).strict(),
  }).strict(),
  z.object({
    ...grant, activity: z.enum(["scheduled", "rescheduled", "completed", "canceled"]),
    revision: z.string().regex(/^[1-9][0-9]{0,8}$/),
    object: z.object({
      is: z.literal("meeting"), title: z.literal("Product demo"),
      starts: z.iso.datetime(), ends: z.iso.datetime().optional(),
    }).strict(),
  }).strict(),
]);
type Person = { email?: string | null; name?: string | null; company?: string | null };
type Prospect = Extract<z.infer<typeof payload>, { activity: "prospect" }>;
type Buyer = Person & { id: string; updatedAt: Date; entity: { name: string; userId: string } | null };
type Result = "ignored" | "duplicate" | "created" | "linked" | "recorded";

/** Match Glove's canonical identity. A digest detects stale or contradictory
 * data. Provenance comes from the subscription signature and workspace. */
export function gloveIdentity(org: string, person: Person) {
  const email = person.email?.trim().toLowerCase();
  if (!email || !z.email().max(254).safeParse(email).success ||
      /@(gmail|googlemail|yahoo|aol|hotmail|live|outlook|msn|icloud|me|protonmail|proton|mail|ymail|fastmail|gmx|qq|163)\./.test(email)) return null;
  if (!label.safeParse(person.name).success || !label.safeParse(person.company).success || person.name!.includes("@")) return null;
  const name = normalizeName(person.name!);
  const company = normalizeCompany(person.company!);
  if (!name || !company || name === "unnamed contact" || name === "prospect") return null;
  return createHash("sha256").update(JSON.stringify(["crm_continuity_v1", org, email, name, company])).digest("hex");
}

export function readGloveActivity(e: InboundEnvelope) {
  if (e.type !== GLOVE_ACTIVITY || e.source !== "adm://glove" || !e.subject) return null;
  const subject = parseUrn(e.subject);
  const parsed = payload.safeParse(e.data);
  if (subject?.app !== "glove" || !parsed.success) return null;
  const data = parsed.data;
  if (subject.kind !== (data.activity === "prospect" ? "prospect" : "demo")) return null;
  const target = data.links.length ? parseUrn(data.links[0].urn) : null;
  if (data.links.length && (target?.app !== "scalar" || target.kind !== "contact")) return null;
  if ((data.origin === "linked" || data.activity !== "prospect") && !target) return null;
  if (data.activity !== "prospect" && data.origin !== "linked") return null;
  if (data.activity === "prospect" && gloveIdentity(e.orgid, {
    email: data.object.email, name: data.object.title, company: data.object.org,
  }) !== data.identity) return null;
  return { subject: e.subject, target: target?.id, data };
}

const select = {
  id: true, name: true, company: true, email: true, updatedAt: true,
  entity: { select: { name: true, userId: true } },
} as const;

export function matchesGloveBuyer(row: Buyer, userId: string, org: string, identity: string) {
  if (row.entity && (row.entity.userId !== userId ||
      (row.company?.trim() && normalizeCompany(row.entity.name) !== normalizeCompany(row.company)))) return false;
  return gloveIdentity(org, { ...row, company: row.entity?.name ?? row.company }) === identity;
}

async function candidates(tx: Prisma.TransactionClient, userId: string, email: string) {
  return tx.contact.findMany({
    where: { userId, email: { equals: email.trim(), mode: "insensitive" } }, select, take: 2,
  });
}

async function prospect(
  tx: Prisma.TransactionClient, cfg: BusConfig, e: InboundEnvelope, userId: string,
  subject: string, target: string | undefined, data: Prospect,
): Promise<Result> {
  const rows = await candidates(tx, userId, data.object.email);
  const current = rows[0];
  if (rows.length > 1 || (current && !matchesGloveBuyer(current, userId, e.orgid, data.identity))) return "ignored";
  if (target && target !== current?.id) return "ignored";
  if (!current && data.origin !== "reviewed") return "ignored";
  const prior = await tx.admetosLink.findFirst({
    where: { userId, recordType: "contact", urn: subject, rel: { in: ["from", "same_as"] } },
    select: { recordId: true },
  });
  if (prior) return prior.recordId === current?.id ? "duplicate" : "ignored";
  const contact = current
    ? await tx.contact.update({
        where: { id: current.id, userId },
        data: { updatedAt: new Date(Math.max(Date.now(), current.updatedAt.getTime() + 1)) },
        select: { id: true },
      })
    : await tx.contact.create({
        data: {
          userId, name: data.object.title, email: data.object.email.toLowerCase(), company: data.object.org,
          source: "glove", tags: [],
        },
        select: { id: true },
      });
  await tx.admetosLink.create({
    data: { userId, recordType: "contact", recordId: contact.id, rel: current ? "same_as" : "from", urn: subject, is: "person" },
  });
  const event = await contactEnvelope(tx, cfg, contact.id, current ? "contact.updated" : "contact.created", e);
  if (!event || event.orgid !== e.orgid) throw Error("Workspace mapping changed.");
  await writeOutbox(tx, event);
  return current ? "linked" : "created";
}

export async function applyGloveActivity(
  db: PrismaClient, cfg: BusConfig, e: InboundEnvelope, userId: string,
): Promise<Result> {
  const input = readGloveActivity(e);
  if (!input) return "ignored";
  const { subject, target, data } = input;
  const where = { orgId_eventId: { orgId: e.orgid, eventId: e.id } };
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.$transaction(async (tx) => {
        // Serialize against installation removal. A transaction still waiting
        // for this workspace must observe the current installation.
        const [bound] = await tx.$queryRaw<{ endedAt: Date | null }[]>
          `SELECT "endedAt" FROM admetos_workspaces WHERE "workspaceId" = ${userId} FOR SHARE`;
        if (!bound || bound.endedAt || await orgForTenant(tx, cfg, userId) !== e.orgid) return "ignored" as const;
        if (await tx.admetosInboundEvent.findUnique({ where })) return "duplicate" as const;
        const receipt = await tx.admetosInboundEvent.create({
          data: { ...where.orgId_eventId, type: e.type, subject, subjectSeq: e.subjectseq && e.subjectseq <= 2147483647 ? e.subjectseq : null },
        });
        if (data.activity === "prospect") return prospect(tx, cfg, e, userId, subject, target, data);
        if (!target) return "ignored" as const;
        const buyer = await tx.contact.findFirst({ where: { userId, id: target }, select });
        if (!buyer?.email || !matchesGloveBuyer(buyer, userId, e.orgid, data.identity) ||
            (await candidates(tx, userId, buyer.email)).length !== 1) return "ignored" as const;
        const key = { userId, recordType: "contact", rel: "mentions", urn: subject };
        const link = await tx.admetosLink.findUnique({ where: { userId_recordType_rel_urn: key } });
        if (link && link.recordId !== buyer.id) return "ignored" as const;
        // The origin's revision orders updates even if the bus accepted two
        // deliveries in reverse. Ignore earlier bookings after a cancellation.
        const revision = Number(data.revision);
        const newer = await tx.admetosInboundEvent.findFirst({
          where: { orgId: e.orgid, subject, type: e.type, outcome: { path: ["revision"], gte: revision } },
          select: { id: true },
        });
        if (newer) return "ignored" as const;
        if (!link) await tx.admetosLink.create({ data: { ...key, is: "meeting", recordId: buyer.id } });
        await tx.activity.create({ data: {
          userId, contactId: buyer.id, kind: "note", actorLabel: "Glove",
          body: "Product demo " + data.activity + ". Scheduled start " + data.object.starts + ".",
        } });
        await tx.admetosInboundEvent.update({
          where: { id: receipt.id }, data: { outcome: { revision, activity: data.activity } },
        });
        return "recorded" as const;
      }, { isolationLevel: "Serializable" });
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === "P2002" && await db.admetosInboundEvent.findUnique({ where })) return "duplicate";
      if (attempt >= 3 || (code !== "P2034" && code !== "P2002")) throw err;
    }
  }
}
