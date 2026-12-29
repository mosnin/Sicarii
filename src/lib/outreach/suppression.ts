// The never-email list: one check used at discovery, enrollment and the send
// gate. An address is blocked when the address itself or its domain is
// suppressed (and not undone).

import { prisma } from "@/lib/prisma";
import type { SuppressionKind } from "@/generated/prisma/client";

export function normalizeEmail(addr: string): string {
  return addr.trim().toLowerCase();
}

export function emailDomain(addr: string): string | null {
  const at = addr.lastIndexOf("@");
  return at > 0 ? addr.slice(at + 1).trim().toLowerCase() : null;
}

export async function isSuppressed(userId: string, addr: string): Promise<{ suppressed: boolean; reason?: string }> {
  const email = normalizeEmail(addr);
  const domain = emailDomain(email);
  const hit = await prisma.suppression.findFirst({
    where: {
      userId,
      undoneAt: null,
      OR: [{ kind: "EMAIL", value: email }, ...(domain ? [{ kind: "DOMAIN" as const, value: domain }] : [])],
    },
    select: { reason: true, kind: true },
  });
  return hit ? { suppressed: true, reason: `${hit.kind.toLowerCase()} ${hit.reason}` } : { suppressed: false };
}

export async function isDomainSuppressed(userId: string, domain: string): Promise<boolean> {
  const hit = await prisma.suppression.findFirst({
    where: { userId, undoneAt: null, kind: "DOMAIN", value: domain.trim().toLowerCase() },
    select: { id: true },
  });
  return !!hit;
}

/** Add (or re-activate) a suppression. Idempotent on (userId, kind, value). */
export async function suppress(
  userId: string,
  input: { kind: SuppressionKind; value: string; reason: string; rule?: string | null; matched?: string | null; sourceMessageId?: string | null },
) {
  const value = input.value.trim().toLowerCase();
  return prisma.suppression.upsert({
    where: { userId_kind_value: { userId, kind: input.kind, value } },
    create: { userId, kind: input.kind, value, reason: input.reason, rule: input.rule ?? null, matched: input.matched ?? null, sourceMessageId: input.sourceMessageId ?? null },
    update: { reason: input.reason, rule: input.rule ?? null, matched: input.matched ?? null, sourceMessageId: input.sourceMessageId ?? null, undoneAt: null },
  });
}
