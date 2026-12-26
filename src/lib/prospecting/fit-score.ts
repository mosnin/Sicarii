// Recompute and store the deterministic fit score (Entity.fitScore +
// fitReasons). The scoring itself is pure (fit.ts); this module gathers the
// inputs for one tenant and writes the result.

import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { getOutreachSettings } from "@/lib/outreach/settings";
import { computeFit } from "@/lib/prospecting/fit";
import { readGuess } from "@/lib/prospecting/email-status";
import { newestSignals } from "@/lib/prospecting/signal-store";

export async function recomputeFit(userId: string, entityId: string) {
  const entity = await prisma.entity.findUnique({
    where: { id: entityId },
    select: {
      id: true, userId: true, name: true, industry: true, description: true, tags: true,
      contacts: { select: { title: true, email: true, emailStatus: true, enrichment: true }, take: 200 },
    },
  });
  if (!entity || entity.userId !== userId) throw new OpError("Entity not found", 404);
  const [user, settings, signals] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { productContext: true } }),
    getOutreachSettings(userId),
    newestSignals(userId, entityId),
  ]);
  const { score, reasons } = computeFit({
    entity,
    productContext: user?.productContext ?? null,
    contacts: entity.contacts.map((c) => ({
      title: c.title,
      email: c.email,
      // A contact with no email but a stored guess counts as "guess".
      emailStatus: c.emailStatus ?? (c.email ? null : readGuess(c.enrichment) ? "guess" : null),
    })),
    signals,
    confirmedCodes: settings.confirmedSignals,
  });
  await prisma.entity.update({ where: { id: entityId }, data: { fitScore: score, fitReasons: reasons as unknown as Prisma.InputJsonValue } });
  return { entityId, fitScore: score, fitReasons: reasons };
}

/** Recompute for one entity, or for the tenant's most recently updated entities (max 200). */
export async function recomputeFitMany(userId: string, input: { entityId?: string; limit?: number } = {}) {
  if (input.entityId) return { updated: 1, results: [await recomputeFit(userId, input.entityId)] };
  const limit = Math.min(Math.max(input.limit ?? 100, 1), 200);
  const entities = await prisma.entity.findMany({ where: { userId, status: { not: "ARCHIVED" } }, orderBy: { updatedAt: "desc" }, select: { id: true }, take: limit });
  const results = [];
  for (const e of entities) results.push(await recomputeFit(userId, e.id));
  return { updated: results.length, results: results.map((r) => ({ entityId: r.entityId, fitScore: r.fitScore })) };
}
