import { z } from "zod";
import { prisma } from "@/lib/prisma";
import type { Caller } from "./work";

export const source = z.object({
  url: z.url({ protocol: /^https$/ }).max(400),
  statement: z.string().trim().min(8).max(700),
  days: z.number().int().min(1).max(365),
});
export function approved(userId: string) {
  return prisma.salesSource.findMany({
    where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
    take: 30,
    select: { id: true, statement: true, url: true, expiresAt: true },
  });
}
export function publish(c: Caller, q: z.infer<typeof source>) {
  return prisma.salesSource.create({
    data: {
      userId: c.userId,
      approvedBy: c.actor,
      url: q.url,
      statement: q.statement,
      expiresAt: new Date(Date.now() + q.days * 86400000),
    },
    select: { id: true },
  });
}
export function revoke(c: Caller, id: string) {
  return prisma.salesSource.updateMany({
    where: { id, userId: c.userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}
