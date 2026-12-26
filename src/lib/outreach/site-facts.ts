// Site facts for the writer (Card 0020, gap row 27): turn what Scalar already
// stores about a company (the entity's description and enrichment, the
// analyze-site result under enrichment.website_analysis, and EntitySignal
// observations) into short fact lines an email can be built on.
//
// No network calls: everything here was fetched earlier by the enrichment,
// analyze-site and signal paths. All of it came from the web, so the writer
// fences these lines with wrapUntrusted before they reach a model.

import { prisma } from "@/lib/prisma";

export interface SiteFactEntity {
  name: string;
  domain?: string | null;
  website?: string | null;
  industry?: string | null;
  size?: string | null;
  location?: string | null;
  description?: string | null;
  enrichment?: unknown;
  fitScore?: number | null;
  fitReasons?: unknown;
}

export interface SiteFactSignal {
  code: string;
  num?: number | null;
  text?: string | null;
  evidence?: string | null;
  source: string;
  observedAt: Date;
}

export interface SiteFact {
  /** Where it came from: description | analysis | enrichment | signal:<code> | fit. */
  source: string;
  text: string;
  /** Signal code when the fact is a signal (drives playbook choice). */
  signal?: string;
}

const MAX_FACTS = 14;

function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 3).trimEnd()}...` : t;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function day(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Newest observation per signal code, newest first. */
export function latestSignals(signals: SiteFactSignal[]): SiteFactSignal[] {
  const byCode = new Map<string, SiteFactSignal>();
  for (const s of signals) {
    const cur = byCode.get(s.code);
    if (!cur || s.observedAt > cur.observedAt) byCode.set(s.code, s);
  }
  return [...byCode.values()].sort((a, b) => b.observedAt.getTime() - a.observedAt.getTime());
}

/** Pure: entity + signals to fact lines (deduped, capped, short). */
export function buildSiteFacts(entity: SiteFactEntity, signals: SiteFactSignal[] = []): SiteFact[] {
  const facts: SiteFact[] = [];
  const seen = new Set<string>();
  const push = (f: SiteFact) => {
    const key = f.text.toLowerCase();
    if (!f.text || seen.has(key)) return;
    seen.add(key);
    facts.push(f);
  };

  // Signals first: they are dated, specific observations, the best tips.
  for (const s of latestSignals(signals)) {
    const parts = [s.text ? clip(s.text, 160) : null, s.num != null ? `value ${s.num}` : null].filter(Boolean);
    const evidence = s.evidence ? ` (evidence: ${clip(s.evidence, 160)})` : "";
    push({
      source: `signal:${s.code}`,
      signal: s.code,
      text: `Signal ${s.code}${parts.length ? `: ${parts.join(", ")}` : ""}${evidence}, seen ${day(s.observedAt)} via ${s.source}`,
    });
  }

  const description = str(entity.description);
  if (description) push({ source: "description", text: `What ${entity.name} says it does: ${clip(description, 300)}` });

  const enrichment = obj(entity.enrichment);
  const analysis = obj(enrichment?.website_analysis);
  if (analysis) {
    const desc = str(analysis.description);
    if (desc && desc !== description) push({ source: "analysis", text: `From their website: ${clip(desc, 300)}` });
    const services = Array.isArray(analysis.services)
      ? (analysis.services as unknown[]).map(str).filter((x): x is string => !!x).slice(0, 6)
      : [];
    if (services.length) push({ source: "analysis", text: `Services listed on their site: ${clip(services.join(", "), 240)}` });
  }

  // A few well-known enrichment keys providers write; never the whole blob.
  if (enrichment) {
    for (const key of ["summary", "tagline", "headline", "funding", "last_funding", "employees", "technologies", "tech_stack", "founded"]) {
      const v = enrichment[key];
      const text = str(v) ?? (Array.isArray(v) ? (v as unknown[]).map(str).filter(Boolean).slice(0, 8).join(", ") : null) ??
        (typeof v === "number" ? String(v) : null);
      if (text) push({ source: "enrichment", text: `${key.replace(/_/g, " ")}: ${clip(text, 200)}` });
    }
  }

  const basics = [
    str(entity.industry) ? `industry ${str(entity.industry)}` : null,
    str(entity.size) ? `size ${str(entity.size)}` : null,
    str(entity.location) ? `based in ${str(entity.location)}` : null,
  ].filter(Boolean);
  if (basics.length) push({ source: "enrichment", text: `${entity.name}: ${basics.join(", ")}` });

  const reasons = Array.isArray(entity.fitReasons) ? (entity.fitReasons as unknown[]) : [];
  const labels = reasons.map((r) => str(obj(r)?.label)).filter((x): x is string => !!x).slice(0, 5);
  if (labels.length) push({ source: "fit", text: `Fit reasons (score ${entity.fitScore ?? "n/a"}): ${labels.join("; ")}` });

  return facts.slice(0, MAX_FACTS);
}

/** Load and build site facts for one of the tenant's entities. */
export async function loadSiteFacts(userId: string, entityId: string): Promise<SiteFact[]> {
  const entity = await prisma.entity.findFirst({
    where: { id: entityId, userId },
    select: {
      name: true, domain: true, website: true, industry: true, size: true, location: true,
      description: true, enrichment: true, fitScore: true, fitReasons: true,
    },
  });
  if (!entity) return [];
  const signals = await prisma.entitySignal.findMany({
    where: { userId, entityId },
    orderBy: { observedAt: "desc" },
    take: 40,
    select: { code: true, num: true, text: true, evidence: true, source: true, observedAt: true },
  });
  return buildSiteFacts(entity, signals);
}
