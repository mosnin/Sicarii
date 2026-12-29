import { z } from "zod";
import type { PrismaClient } from "@/generated/prisma/client";
import { busConfig } from "@/lib/admetos/bus";
import { queueOpenDeals } from "@/lib/admetos/outbox";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { committeeRoles } from "./committee-roles";

export async function importPurchases(userId: string, pipelineId: string, ids: string[], db: PrismaClient = prisma) {
  return db.$transaction(async tx => {
    const pipeline = await tx.pipeline.findFirst({ where: { id: pipelineId, userId }, select: { id: true } });
    if (!pipeline) throw new OpError("Pipeline not found.", 404);
    const owned = await tx.contact.findMany({ where: { userId, id: { in: ids } }, select: { id: true } });
    if (!owned.length) return { count: 0 };
    const data = owned.map(c => ({ userId, pipelineId, contactId: c.id }));
    const cfg = busConfig();
    if (!cfg) return tx.pipelineEntry.createMany({ data, skipDuplicates: true });
    const rows = await tx.pipelineEntry.createManyAndReturn({
      data, skipDuplicates: true, select: { id: true, contactId: true, stage: true, updatedAt: true },
    });
    await queueOpenDeals(tx, cfg, userId, rows);
    return { count: rows.length };
  });
}

const purchase = z.object({
  contactId: z.string().uuid(), key: z.string().uuid(), name: z.string().trim().min(1).max(120),
}).strict();
const membership = z.array(z.object({ contactId: z.string().uuid(), role: z.enum(committeeRoles) }).strict()).max(20);
const edit = z.object({
  expectedRevision: z.number().int().min(0).max(2147483646), members: membership,
}).strict();

function scope(userId: string, id: string) {
  return { id, userId, pipeline: { userId }, contact: { userId } };
}

export async function openOpportunity(userId: string, pipelineId: string, body: unknown, db: PrismaClient = prisma) {
  const parsed = purchase.safeParse(body);
  if (!parsed.success) throw new OpError("A buyer, purchase name and request key are required.", 422);
  const { contactId, name, key } = parsed.data;
  return db.$transaction(async tx => {
    const pipeline = await tx.pipeline.findFirst({ where: { id: pipelineId, userId }, select: { id: true } });
    const contact = await tx.contact.findFirst({ where: { id: contactId, userId }, select: { id: true } });
    if (!pipeline || !contact) throw new OpError("Pipeline or contact not found.", 404);
    const where = { pipelineId, userId, contactId, opportunityKey: key };
    const inserted = await tx.pipelineEntry.createMany({
      data: [{ ...where, opportunityName: name }], skipDuplicates: true,
    });
    const entry = await tx.pipelineEntry.findFirst({
      where, select: { id: true, opportunityName: true, stage: true, contactId: true, pipelineId: true, updatedAt: true },
    });
    if (!entry || entry.opportunityName !== name) throw new OpError("This request key already names another purchase.", 409);
    const cfg = busConfig();
    if (cfg && inserted.count) await queueOpenDeals(tx, cfg, userId, [entry]);
    return { entry, created: inserted.count === 1 };
  });
}

export async function committeeHistory(userId: string, entryId: string, db: PrismaClient = prisma) {
  const entry = await db.pipelineEntry.findFirst({
    where: scope(userId, entryId),
    select: { id: true, opportunityName: true, contactId: true, committeeRevision: true,
      committees: { select: { createdAt: true, revision: true, members: true }, orderBy: { revision: "desc" }, take: 21 } },
  });
  if (!entry) throw new OpError("Opportunity not found.", 404);
  const { committees, ...opportunity } = entry;
  const history = committees.slice(0, 20).map(row => ({ ...row, members: membership.parse(row.members) }));
  const ids = new Set([entry.contactId, ...history.flatMap(row => row.members.map(m => m.contactId))]);
  const people = await db.contact.findMany({ where: { userId, id: { in: [...ids] } }, select: { id: true, name: true, company: true } });
  return { ...opportunity, history, people, more: committees.length > 20 };
}

export async function setCommittee(userId: string, actorId: string, entryId: string, body: unknown, db: PrismaClient = prisma) {
  const parsed = edit.safeParse(body);
  if (!parsed.success) throw new OpError("Invalid committee. Select up to 20 roles.", 422);
  const { expectedRevision, members } = parsed.data;
  if (new Set(members.map(m => m.contactId + ":" + m.role)).size !== members.length) {
    throw new OpError("Duplicate role for the same person.", 422);
  }
  return db.$transaction(async tx => {
    const where = scope(userId, entryId);
    const entry = await tx.pipelineEntry.findFirst({ where, select: { id: true } });
    if (!entry) throw new OpError("Opportunity not found.", 404);
    const ids = [...new Set(members.map(m => m.contactId))];
    if (await tx.contact.count({ where: { userId, id: { in: ids } } }) !== ids.length) {
      throw new OpError("Contact not found.", 404);
    }
    const updated = await tx.pipelineEntry.updateMany({
      where: { ...where, committeeRevision: expectedRevision }, data: { committeeRevision: { increment: 1 } },
    });
    if (updated.count !== 1) throw new OpError("Committee changed. Refresh before saving.", 409);
    return tx.opportunityCommittee.create({
      data: { entryId, actorId, revision: expectedRevision + 1, members },
      select: { revision: true, createdAt: true },
    });
  });
}
