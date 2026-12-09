// Per-tenant outbound settings (OutreachSettings), created lazily with the
// schema defaults on first read. One row per tenant, never columns on users.

import { prisma } from "@/lib/prisma";
import type { OutreachSettings } from "@/generated/prisma/client";

export type { OutreachSettings };

export async function getOutreachSettings(userId: string): Promise<OutreachSettings> {
  const found = await prisma.outreachSettings.findUnique({ where: { userId } });
  if (found) return found;
  return prisma.outreachSettings.upsert({ where: { userId }, create: { userId }, update: {} });
}

export type OutreachSettingsPatch = Partial<
  Omit<OutreachSettings, "id" | "userId" | "createdAt" | "updatedAt" | "offer" | "customPlaybooks">
> & { offer?: unknown };

export async function updateOutreachSettings(userId: string, patch: OutreachSettingsPatch): Promise<OutreachSettings> {
  await getOutreachSettings(userId);
  const { offer, ...rest } = patch;
  return prisma.outreachSettings.update({
    where: { userId },
    data: { ...rest, ...(offer !== undefined ? { offer: offer as object } : {}) },
  });
}
