/**
 * Signals on a contact or a company: run the detectors, attach what passes,
 * publish each new one as signal.detected in the same transaction, and list
 * them. Shared by the MCP tools and the app, scoped to the tenant on every
 * read and write.
 */

import { randomUUID } from "node:crypto";

import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { busConfig, TokenCache, type BusConfig, type BusDeps } from "@/lib/admetos/bus";
import { buildEnvelope, formatUrn, parseUrn, signalEventData, type Envelope } from "@/lib/admetos/objects";
import { orgForTenant, withEvents, writeOutboxMany } from "@/lib/admetos/outbox";
import { classifyReply } from "./reply";
import { OpError } from "@/lib/op-error";

import { exploriumEnrichmentSource, GraphUnavailable, httpGraphReader } from "./adapters";
import { admit, kindFromName, SIGNAL_KIND_NAMES, type SignalKind, type SignalTarget } from "./core";
import { detectFromEnrichment, detectFromGraph, detectFromScalar, type EnrichmentSource, type GraphReader } from "./detectors";

type Db = PrismaClient | Prisma.TransactionClient;

async function getPrisma(): Promise<PrismaClient> {
  return (await import("@/lib/prisma")).prisma;
}

/** Which record a URN names in this tenant, or a 404. Only Scalar's own contacts and companies carry signals. */
export async function resolveTarget(db: Db, userId: string, urn: string): Promise<SignalTarget> {
  const p = parseUrn(urn);
  if (!p || p.app !== "scalar" || (p.kind !== "contact" && p.kind !== "company")) {
    throw new OpError("urn must name a Scalar contact or company: urn:admetos:scalar:contact:<id> or urn:admetos:scalar:company:<id>", 400);
  }
  if (p.kind === "contact") {
    const c = await db.contact.findFirst({
      where: { id: p.id, userId },
      select: { id: true, name: true, email: true, company: true, entityId: true, entity: { select: { domain: true } } },
    });
    if (!c) throw new OpError("Contact not found", 404);
    return { type: "contact", id: c.id, name: c.name, email: c.email, company: c.company, entityId: c.entityId, companyDomain: c.entity?.domain ?? null };
  }
  const e = await db.entity.findFirst({ where: { id: p.id, userId }, select: { id: true, name: true, domain: true } });
  if (!e) throw new OpError("Company not found", 404);
  return { type: "company", id: e.id, name: e.name, domain: e.domain };
}

const tokens = new TokenCache();

export interface DetectPorts {
  /** The Graph for this tenant's org, null when Scalar is not on the bus or the account is not in an org. */
  graph?: GraphReader | null;
  enrichment?: EnrichmentSource | null;
  credits?: { ensure(userId: string): Promise<void>; spend(userId: string, ref: string): Promise<void> };
  now?: Date;
  db?: PrismaClient;
}

export type DetectorStatus = "ran" | "off" | "unavailable" | "not_applicable";

export interface DetectResult {
  urn: string;
  attached: SignalView[];
  detectors: { scalar: DetectorStatus; graph: DetectorStatus; enrichment: DetectorStatus };
  /** Why a detector did not run or answer, in words. */
  notes: string[];
}

export interface SignalView {
  id: string;
  urn: string;
  kind: string;
  title: string;
  source: string;
  detector: string;
  score: number;
  observedAt: string;
  verifiedAt: string;
}

type SignalRow = {
  id: string;
  contactId: string | null;
  entityId: string | null;
  kind: SignalKind;
  title: string;
  source: string;
  detector: string;
  score: number;
  observedAt: Date;
  verifiedAt: Date;
};

export function signalView(r: SignalRow): SignalView {
  return {
    id: r.id,
    urn: r.contactId ? formatUrn("contact", r.contactId) : formatUrn("company", r.entityId!),
    kind: SIGNAL_KIND_NAMES[r.kind],
    title: r.title,
    source: r.source,
    detector: r.detector,
    score: r.score,
    observedAt: r.observedAt.toISOString(),
    verifiedAt: r.verifiedAt.toISOString(),
  };
}

async function defaultGraph(db: Db, userId: string, cfg: BusConfig | null): Promise<GraphReader | null> {
  if (!cfg) return null;
  const orgId = await orgForTenant(db, cfg, userId);
  if (!orgId) return null;
  const deps: BusDeps = { fetch, now: Date.now, cache: tokens };
  return httpGraphReader(cfg, orgId, deps);
}

async function defaultCredits() {
  const { ensureCredits, spendCredits } = await import("@/lib/credits");
  return {
    ensure: (userId: string) => ensureCredits(userId, "company_aspect"),
    spend: (userId: string, ref: string) => spendCredits(userId, "company_aspect", { ref }),
  };
}

/** The contact's own activity the Scalar detector reads: the last 180 days, bounded. */
async function contactActivity(db: Db, contactId: string, since: Date) {
  const [emails, social, calls, deals] = await Promise.all([
    db.contactEmail.findMany({ where: { contactId, createdAt: { gte: since } }, select: { id: true, subject: true, body: true, direction: true, sentAt: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: 200 }),
    db.contactSocialMessage.findMany({ where: { contactId, createdAt: { gte: since } }, select: { id: true, channel: true, body: true, direction: true, sentAt: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: 200 }),
    db.contactCall.findMany({ where: { contactId, createdAt: { gte: since } }, select: { id: true, status: true, durationSec: true, startedAt: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: 100 }),
    db.pipelineEntry.findMany({ where: { contactId }, select: { id: true, stage: true, lastActivityAt: true, pipeline: { select: { name: true } } }, take: 50 }),
  ]);
  return { emails, social, calls, deals: deals.map((d) => ({ id: d.id, stage: d.stage, lastActivityAt: d.lastActivityAt, pipelineName: d.pipeline.name })) };
}

/** signal.detected for each new signal, as the transaction sees the record now. Nothing when the account is in no org. */
async function signalEnvelopes(tx: Db, cfg: BusConfig, userId: string, target: SignalTarget, rows: readonly SignalRow[]): Promise<Envelope[]> {
  if (rows.length === 0) return [];
  const orgId = await orgForTenant(tx, cfg, userId);
  if (!orgId) return [];
  let record: Parameters<typeof signalEventData>[0];
  if (target.type === "contact") {
    const c = await tx.contact.findUnique({ where: { id: target.id }, select: { id: true, name: true, email: true, company: true, entityId: true } });
    if (!c) return [];
    const entity = c.entityId ? await tx.entity.findUnique({ where: { id: c.entityId }, select: { id: true, name: true } }) : null;
    const stored = await tx.admetosLink.findMany({ where: { userId, recordType: "contact", recordId: c.id }, select: { rel: true, urn: true, is: true, title: true }, take: 19 });
    record = { contact: { ...c, entity }, stored };
  } else {
    record = { company: { id: target.id, name: target.name, domain: target.domain } };
  }
  return rows.map((r) =>
    buildEnvelope({
      name: "signal.detected",
      kind: target.type,
      recordId: target.id,
      at: r.verifiedAt,
      orgId,
      change: r.id,
      data: signalEventData(record, r),
    }),
  );
}

/**
 * Run every detector that can run on the record, attach what passes the
 * accuracy rule and has not been attached before, and publish each new
 * signal. The enrichment provider is paid: its credits are checked before it
 * is asked and spent only when it attached something.
 */
export async function detectSignals(userId: string, urn: string, ports: DetectPorts = {}): Promise<DetectResult> {
  const db = ports.db ?? (await getPrisma());
  const now = ports.now ?? new Date();
  const target = await resolveTarget(db, userId, urn);
  const cfg = busConfig();
  const notes: string[] = [];
  const detectors: DetectResult["detectors"] = { scalar: "not_applicable", graph: "off", enrichment: "not_applicable" };
  const candidates = [];

  if (target.type === "contact") {
    const since = new Date(now.getTime() - 180 * 24 * 60 * 60 * 1000);
    const activity = await contactActivity(db, target.id, since);
    if ([...activity.emails, ...activity.social].some((m) => m.direction === "INBOUND" && classifyReply(m) === "opt_out")) {
      notes.push("An inbound message requests no further contact. Hold outreach and review permissions.");
    }
    candidates.push(...detectFromScalar(target, activity));
    detectors.scalar = "ran";
  }

  const graph = ports.graph !== undefined ? ports.graph : await defaultGraph(db, userId, cfg);
  if (graph) {
    try {
      candidates.push(...(await detectFromGraph(target, graph)));
      detectors.graph = "ran";
    } catch (e) {
      if (!(e instanceof GraphUnavailable)) throw e;
      detectors.graph = "unavailable";
      notes.push(e.message);
    }
  } else {
    notes.push("The Admetos Graph is off: this workspace is not connected to an Admetos org.");
  }

  let enrichmentRan = false;
  if (target.type === "company") {
    const source = ports.enrichment !== undefined ? ports.enrichment : exploriumEnrichmentSource();
    if (!source) {
      detectors.enrichment = "off";
      notes.push("The enrichment provider is not configured.");
    } else if (!target.domain) {
      detectors.enrichment = "off";
      notes.push("The company has no domain, so the enrichment provider was not asked.");
    } else {
      const credits = ports.credits ?? (await defaultCredits());
      await credits.ensure(userId);
      candidates.push(...(await detectFromEnrichment(target, source)));
      detectors.enrichment = "ran";
      enrichmentRan = true;
    }
  }

  const keysOf = admit(target, candidates, new Set(), now).map((c) => c.dedupeKey);
  const known = keysOf.length
    ? new Set((await db.signal.findMany({ where: { userId, dedupeKey: { in: keysOf } }, select: { dedupeKey: true } })).map((r) => r.dedupeKey))
    : new Set<string>();
  const fresh = admit(target, candidates, known, now);

  const rows: SignalRow[] = fresh.map((c) => ({
    id: randomUUID(),
    contactId: target.type === "contact" ? target.id : null,
    entityId: target.type === "company" ? target.id : null,
    kind: c.kind,
    title: c.title,
    source: c.source,
    detector: c.detector,
    score: c.score,
    observedAt: c.observedAt,
    verifiedAt: now,
  }));

  // A detection racing this one may attach the same signal first; skipDuplicates
  // leaves it out here, and only what this call actually wrote is published,
  // charged for and reported.
  const attached = await withEvents(
    async (tx) => {
      if (!rows.length) return [];
      await tx.signal.createMany({ data: rows.map((r, i) => ({ ...r, userId, dedupeKey: fresh[i]!.dedupeKey })), skipDuplicates: true });
      const written = new Set((await tx.signal.findMany({ where: { userId, id: { in: rows.map((r) => r.id) } }, select: { id: true } })).map((r) => r.id));
      return rows.filter((r) => written.has(r.id));
    },
    async (tx, written, cfgNow) => {
      await writeOutboxMany(tx, await signalEnvelopes(tx, cfgNow, userId, target, written));
    },
    db,
  );

  if (enrichmentRan && attached.some((r) => r.detector === "enrichment")) {
    await (ports.credits ?? (await defaultCredits())).spend(userId, `signals:${target.id}:${now.toISOString()}`);
  }

  return { urn: formatUrn(target.type, target.id), attached: attached.map(signalView), detectors, notes };
}

/** A record's signals, or the tenant's newest, highest first within a day. */
export async function listSignals(
  userId: string,
  opts: { urn?: string; kind?: string; limit?: number } = {},
  db?: PrismaClient,
): Promise<{ signals: SignalView[] }> {
  const client = db ?? (await getPrisma());
  const where: Prisma.SignalWhereInput = { userId };
  if (opts.urn) {
    const target = await resolveTarget(client, userId, opts.urn);
    if (target.type === "contact") where.contactId = target.id;
    else where.entityId = target.id;
  }
  if (opts.kind) {
    const kind = kindFromName(opts.kind);
    if (!kind) throw new OpError(`kind must be one of ${Object.values(SIGNAL_KIND_NAMES).join(", ")}`, 400);
    where.kind = kind;
  }
  const rows = await client.signal.findMany({
    where,
    orderBy: { observedAt: "desc" },
    take: Math.min(Math.max(opts.limit ?? 50, 1), 200),
    select: { id: true, contactId: true, entityId: true, kind: true, title: true, source: true, detector: true, score: true, observedAt: true, verifiedAt: true },
  });
  return { signals: rows.map(signalView) };
}
