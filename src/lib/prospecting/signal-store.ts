// Reading and confirming website signals (EntitySignal rows). The newest
// observation per entity + code wins; HIRING_ROLE is keyed per role title.

import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { getOutreachSettings, updateOutreachSettings } from "@/lib/outreach/settings";
import { FREE_SIGNAL_CODES, SIGNAL_CATALOG, SIGNAL_CODES } from "@/lib/prospecting/signals";

export interface StoredSignal {
  code: string;
  num: number | null;
  text: string | null;
  evidence: string | null;
  source: string;
  observedAt: Date;
}

export function signalKey(code: string, text: string | null): string {
  return code === "HIRING_ROLE" ? `${code}|${(text ?? "").toLowerCase()}` : code;
}

export function isActive(s: { num: number | null }): boolean {
  return s.num == null || s.num > 0;
}

/** Newest observation per code (per role for HIRING_ROLE) for one entity. */
export async function newestSignals(userId: string, entityId: string): Promise<StoredSignal[]> {
  const rows = await prisma.entitySignal.findMany({
    where: { userId, entityId },
    orderBy: { observedAt: "desc" },
    take: 500,
    select: { code: true, num: true, text: true, evidence: true, source: true, observedAt: true },
  });
  const seen = new Map<string, StoredSignal>();
  for (const r of rows) {
    const k = signalKey(r.code, r.text);
    if (!seen.has(k)) seen.set(k, r);
  }
  return [...seen.values()];
}

/** The signals an entity carries now (newest observation, still present). */
export async function getEntitySignals(userId: string, entityId: string) {
  const entity = await prisma.entity.findUnique({ where: { id: entityId }, select: { userId: true, name: true, profiledAt: true, enrichment: true } });
  if (!entity || entity.userId !== userId) throw new OpError("Entity not found", 404);
  const all = await newestSignals(userId, entityId);
  const profile = entity.enrichment && typeof entity.enrichment === "object" && !Array.isArray(entity.enrichment) ? (entity.enrichment as Record<string, unknown>).profile ?? null : null;
  return {
    entityId,
    name: entity.name,
    profiledAt: entity.profiledAt,
    profile,
    signals: all.filter(isActive).map((s) => ({ ...s, label: SIGNAL_CATALOG.find((c) => c.code === s.code)?.label ?? s.code })),
    cleared: all.filter((s) => !isActive(s)).map((s) => ({ code: s.code, text: s.text, observedAt: s.observedAt })),
  };
}

/** Catalog + what this tenant confirmed + how many companies carry each signal now. */
export async function getSignalsOverview(userId: string) {
  const settings = await getOutreachSettings(userId);
  const counts = await prisma.$queryRaw<{ code: string; companies: bigint }[]>(Prisma.sql`
    WITH latest AS (
      SELECT DISTINCT ON ("entityId", code, CASE WHEN code = 'HIRING_ROLE' THEN lower(coalesce(text, '')) ELSE '' END)
        "entityId", code, num
      FROM entity_signals
      WHERE "userId" = ${userId}
      ORDER BY "entityId", code, CASE WHEN code = 'HIRING_ROLE' THEN lower(coalesce(text, '')) ELSE '' END, "observedAt" DESC
    )
    SELECT code, COUNT(DISTINCT "entityId") AS companies
    FROM latest
    WHERE num IS NULL OR num > 0
    GROUP BY code
  `);
  const byCode = new Map(counts.map((c) => [c.code, Number(c.companies)]));
  return {
    catalog: SIGNAL_CATALOG.map((s) => ({ ...s, confirmed: settings.confirmedSignals.includes(s.code), companies: byCode.get(s.code) ?? 0 })),
    confirmed: settings.confirmedSignals,
  };
}

/**
 * Confirm which signals Scalar may collect for this tenant. HUMAN ONLY: the
 * REST route calls this behind a signed-in session; no MCP tool does.
 */
export async function confirmSignals(userId: string, codes: string[] | "free") {
  const list = codes === "free" ? FREE_SIGNAL_CODES : [...new Set(codes.map((c) => c.trim().toUpperCase()))];
  const unknown = list.filter((c) => !SIGNAL_CODES.has(c));
  if (unknown.length) throw new OpError(`Unknown signal code(s): ${unknown.join(", ")}`, 400);
  const updated = await updateOutreachSettings(userId, { confirmedSignals: list });
  return { confirmed: updated.confirmedSignals };
}
