/**
 * Scalar's events on the Admetos bus (Admetos ADR 0060). Every event row is
 * written to admetos_outbox in the same transaction as the change it
 * describes (`withEvents`), so a crash can never commit the change without
 * its event, and a rolled-back change queues nothing. An Inngest cron drains
 * the outbox (src/inngest/functions.ts): each row is claimed under a lease, so
 * two drains never send it at once; outages are retried on the contract's
 * schedule (eight attempts, 30 seconds doubling, capped at an hour); a
 * refusal, or a row still failing after the last attempt, is a dead letter,
 * kept 30 days and listed and redriven by an operator
 * (/api/cron/admetos-dead-letters, behind CRON_SECRET).
 *
 * Nothing is queued unless the bus is configured and the account is a
 * workspace mapped to an Admetos org. Personal accounts never publish: their
 * records are not the workspace's.
 */

import { randomUUID } from "node:crypto";

import type { Prisma, PrismaClient } from "@/generated/prisma/client";

import { childTraceparent, currentTraceparent, traceIdOf } from "./trace";
import { busConfig, publish, TokenCache, type BusConfig, type BusDeps } from "./bus";
import { DEAD_LETTER_RETENTION_MS, DELIVERY_POLICY, retryDelayMs, type DeadLetter } from "./delivery";
import {
  buildEnvelope,
  contactEventData,
  dealEventData,
  dealState,
  formatUrn,
  idempotencyKey,
  type Cause,
  type Envelope,
  type PipelineStage,
  type ScalarEventName,
} from "./objects";

type Db = PrismaClient | Prisma.TransactionClient;

/** The Admetos org an account publishes to, or null. */
export async function orgForTenant(db: Db, cfg: BusConfig, tenantId: string): Promise<string | null> {
  const row = await db.admetosWorkspace.findUnique({ where: { workspaceId: tenantId }, select: { issuer: true, orgId: true, endedAt: true } });
  return row && !row.endedAt && row.issuer === cfg.issuer ? row.orgId : null;
}

/** The contact's event, as of now. Null when the contact is gone or not in an org. */
export async function contactEnvelope(
  db: Db,
  cfg: BusConfig,
  contactId: string,
  name: Extract<ScalarEventName, "contact.created" | "contact.updated">,
  cause?: Cause,
): Promise<Envelope | null> {
  const contact = await db.contact.findUnique({
    where: { id: contactId },
    select: { id: true, userId: true, name: true, email: true, company: true, entityId: true, updatedAt: true },
  });
  if (!contact) return null;
  const orgId = await orgForTenant(db, cfg, contact.userId);
  if (!orgId) return null;
  const entity = contact.entityId
    ? await db.entity.findUnique({ where: { id: contact.entityId }, select: { id: true, name: true } })
    : null;
  const stored = await db.admetosLink.findMany({
    where: { userId: contact.userId, recordType: "contact", recordId: contact.id },
    select: { rel: true, urn: true, is: true, title: true },
    take: 19,
  });
  return buildEnvelope({
    name,
    kind: "contact",
    recordId: contact.id,
    at: contact.updatedAt,
    orgId,
    data: contactEventData({ ...contact, entity }, stored),
    cause,
  });
}

type DealSnapshot = { stage: string; amount: number | null; currency: string | null };
type Previous = DealSnapshot | string | null | undefined;
type DealChange = Extract<ScalarEventName, `deal.${string}`>;

export function dealChange(before: Previous, after: DealSnapshot): DealChange | null {
  const previous = typeof before === "string" ? before : before?.stage;
  const closed = after.stage === "WON" || after.stage === "LOST";
  if (!closed) return previous === "WON" || previous === "LOST" ? "deal.reopened" : null;
  if (previous !== after.stage) return after.stage === "WON" ? "deal.won" : "deal.lost";
  if (before && typeof before !== "string" && (before.amount !== after.amount || before.currency !== after.currency)) {
    return "deal.corrected";
  }
  return null;
}

export async function dealEnvelope(db: Db, cfg: BusConfig, entryId: string, before?: Previous): Promise<Envelope | null> {
  const entry = await db.pipelineEntry.findUnique({
    where: { id: entryId },
    select: { id: true, userId: true, stage: true, amount: true, currency: true, pipelineId: true, contactId: true, updatedAt: true, closedAt: true },
  });
  if (!entry) return null;
  const name = dealChange(before, entry);
  if (!name) return null;
  const orgId = await orgForTenant(db, cfg, entry.userId);
  if (!orgId) return null;
  const pipeline = await db.pipeline.findUnique({ where: { id: entry.pipelineId }, select: { name: true } });
  const contact = await db.contact.findUnique({
    where: { id: entry.contactId },
    select: { id: true, name: true, email: true, company: true, entityId: true },
  });
  if (!pipeline || !contact) return null;
  const entity = contact.entityId
    ? await db.entity.findUnique({ where: { id: contact.entityId }, select: { id: true, name: true } })
    : null;
  return buildEnvelope({
    name,
    kind: "deal",
    recordId: entry.id,
    at: entry.updatedAt,
    orgId,
    data: {
      ...dealEventData({
        id: entry.id,
        stage: entry.stage as PipelineStage,
        amount: name === "deal.reopened" ? null : entry.amount,
        currency: name === "deal.reopened" ? null : entry.currency,
        pipeline,
        contact: { ...contact, entity },
      }),
      // The writer advances this timestamp even for two edits in one millisecond.
      revision: entry.updatedAt.getTime(),
      closedAt: name === "deal.reopened" ? null : entry.closedAt?.toISOString() ??
        (name === "deal.corrected" ? null : entry.updatedAt.toISOString()),
    },
  });
}

/** Write one envelope to the outbox. Its id is deterministic, so a repeat is one row. */
export async function writeOutbox(db: Db, envelope: Envelope): Promise<void> {
  await writeOutboxMany(db, [envelope]);
}

/**
 * Write envelopes in one statement, each stamped with the trace of the work
 * that produced it (a child span of the current request, or a new trace).
 */
export async function writeOutboxMany(db: Db, envelopes: readonly Envelope[]): Promise<void> {
  if (envelopes.length === 0) return;
  const parent = currentTraceparent();
  await db.admetosOutbox.createMany({
    data: envelopes.map((e) => {
      const envelope: Envelope = e.traceparent ? e : { ...e, traceparent: childTraceparent(parent) };
      return { id: envelope.id, orgId: envelope.orgid, envelope: envelope as unknown as Prisma.InputJsonValue };
    }),
    skipDuplicates: true,
  });
}

async function getPrisma(): Promise<PrismaClient> {
  return (await import("@/lib/prisma")).prisma;
}

type CardFields = { name: string | null; email: string | null; company: string | null; entityId: string | null };

/** Whether a write changed what the contact's card says. Other fields never leave Scalar. */
export function cardChanged(before: CardFields, after: CardFields): boolean {
  return (
    before.name !== after.name ||
    before.email !== after.email ||
    before.company !== after.company ||
    before.entityId !== after.entityId
  );
}

/**
 * Run a write and queue its events in one transaction (ADR 0060): `write`
 * makes the change through `tx`, `queue` writes the events it causes through
 * the same `tx`. Either both commit or neither does. With the bus off this is
 * the write alone, in a transaction all the same.
 */
export async function withEvents<T>(
  write: (tx: Prisma.TransactionClient) => Promise<T>,
  queue: (tx: Prisma.TransactionClient, result: T, cfg: BusConfig) => Promise<void>,
  db?: PrismaClient,
): Promise<T> {
  const cfg = busConfig();
  const client = db ?? (await getPrisma());
  return client.$transaction(async (tx) => {
    const result = await write(tx);
    if (cfg) await queue(tx, result, cfg);
    return result;
  });
}

/** Queue a contact's event, as the transaction sees it now. Nothing when the contact is in no org. */
export async function queueContactEvent(tx: Db, cfg: BusConfig, contactId: string, name: ContactEventName): Promise<void> {
  const envelope = await contactEnvelope(tx, cfg, contactId, name);
  if (envelope) await writeOutbox(tx, envelope);
}

export type ContactEventName = "contact.created" | "contact.updated";
export interface ContactChange {
  id: string;
  name: ContactEventName;
}

const BATCH = 500;

/**
 * One event per changed contact, as of now, for a batch of writes (bulk
 * enrich, a team share, a discovery run). A contact named twice is one event,
 * and "created" wins over "updated". Contacts in accounts that are not a
 * workspace mapped to an org on this issuer produce nothing. A fixed number
 * of reads per 500 contacts, however many tenants they span.
 */
export async function contactEnvelopes(db: Db, cfg: BusConfig, changes: readonly ContactChange[]): Promise<Envelope[]> {
  const byId = new Map<string, ContactEventName>();
  for (const c of changes) {
    if (!c.id) continue;
    if (!byId.has(c.id) || c.name === "contact.created") byId.set(c.id, c.name);
  }
  const ids = [...byId.keys()];
  const out: Envelope[] = [];
  for (let i = 0; i < ids.length; i += BATCH) {
    const chunk = ids.slice(i, i + BATCH);
    const contacts = await db.contact.findMany({
      where: { id: { in: chunk } },
      select: { id: true, userId: true, name: true, email: true, company: true, entityId: true, updatedAt: true },
    });
    if (contacts.length === 0) continue;
    const tenants = [...new Set(contacts.map((c) => c.userId))];
    const mapped = await db.admetosWorkspace.findMany({
      where: { workspaceId: { in: tenants }, issuer: cfg.issuer },
      select: { workspaceId: true, orgId: true },
    });
    const orgOf = new Map(mapped.map((m) => [m.workspaceId, m.orgId]));
    const inOrg = contacts.filter((c) => orgOf.has(c.userId));
    if (inOrg.length === 0) continue;
    const entityIds = [...new Set(inOrg.map((c) => c.entityId).filter((x): x is string => !!x))];
    const entities = entityIds.length
      ? await db.entity.findMany({ where: { id: { in: entityIds } }, select: { id: true, name: true } })
      : [];
    const entityOf = new Map(entities.map((e) => [e.id, e]));
    const stored = await db.admetosLink.findMany({
      where: { recordType: "contact", recordId: { in: inOrg.map((c) => c.id) } },
      select: { userId: true, recordId: true, rel: true, urn: true, is: true, title: true },
      orderBy: { createdAt: "asc" },
    });
    const linksOf = new Map<string, typeof stored>();
    for (const l of stored) {
      const key = `${l.userId}|${l.recordId}`;
      const list = linksOf.get(key) ?? [];
      if (list.length < 19) list.push(l);
      linksOf.set(key, list);
    }
    for (const c of inOrg) {
      const entity = c.entityId ? entityOf.get(c.entityId) ?? null : null;
      out.push(
        buildEnvelope({
          name: byId.get(c.id)!,
          kind: "contact",
          recordId: c.id,
          at: c.updatedAt,
          orgId: orgOf.get(c.userId)!,
          data: contactEventData({ ...c, entity }, linksOf.get(`${c.userId}|${c.id}`) ?? []),
        }),
      );
    }
  }
  return out;
}

/** Queue one event per changed contact, in the transaction that changed them. One statement per 500 events. */
export async function queueContactEvents(tx: Db, cfg: BusConfig, changes: readonly ContactChange[]): Promise<void> {
  if (changes.length === 0) return;
  const envelopes = await contactEnvelopes(tx, cfg, changes);
  for (let i = 0; i < envelopes.length; i += BATCH) await writeOutboxMany(tx, envelopes.slice(i, i + BATCH));
}

type OpenDeal = { id: string; contactId: string; updatedAt: Date; stage: PipelineStage };

// Graph links are durable. Publish the stable buyer only. Role changes, notes,
// monetary details and decision evidence are read through scoped Scalar tools.
export function openDealEnvelope(orgId: string, entry: OpenDeal) {
  if (entry.stage === "WON" || entry.stage === "LOST") return null;
  return buildEnvelope({
    name: "deal.updated", orgId, kind: "deal", recordId: entry.id, at: entry.updatedAt,
    data: {
      object: { is: "work", title: "Opportunity " + entry.id.slice(0, 8), state: dealState(entry.stage) },
      links: [{ rel: "about", urn: formatUrn("contact", entry.contactId), is: "person" }],
      revision: entry.updatedAt.getTime(),
    },
  });
}

export async function queueOpenDeals(tx: Db, cfg: BusConfig, userId: string, entries: readonly OpenDeal[]) {
  if (!entries.length) return;
  const orgId = await orgForTenant(tx, cfg, userId);
  if (!orgId) return;
  for (let offset = 0; offset < entries.length; offset += BATCH) {
    const envelopes = entries.slice(offset, offset + BATCH).map(e => openDealEnvelope(orgId, e)).filter(e => e !== null);
    await writeOutboxMany(tx, envelopes);
  }
}

// Capture the affected IDs before PostgreSQL cascades a contact or pipeline
// deletion. A tombstone retires the Graph card only, never a booked outcome.
export async function removeWithDeals<T>(
  db: PrismaClient, userId: string, filter: Prisma.PipelineEntryWhereInput,
  remove: (tx: Prisma.TransactionClient) => Promise<T>,
) {
  const cfg = busConfig();
  if (!cfg) return remove(db);
  return db.$transaction(async tx => {
    const orgId = await orgForTenant(tx, cfg, userId);
    if (!orgId) return remove(tx);
    const rows = await tx.pipelineEntry.findMany({
      where: { ...filter, userId }, select: { id: true, updatedAt: true },
    });
    const result = await remove(tx);
    for (let i = 0; i < rows.length; i += BATCH) {
      await writeOutboxMany(tx, rows.slice(i, i + BATCH).map(row => buildEnvelope({
        name: "deal.deleted", orgId, kind: "deal", recordId: row.id, data: {},
        at: new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1)),
      })));
    }
    return result;
  }, { isolationLevel: "Serializable" });
}

/** Queue an outcome transition or value correction in the same transaction. */
export async function queueDealEvent(tx: Db, cfg: BusConfig, entryId: string, before: Previous): Promise<void> {
  const envelope = await dealEnvelope(tx, cfg, entryId, before);
  if (envelope) return writeOutbox(tx, envelope);
  const entry = await tx.pipelineEntry.findUnique({
    where: { id: entryId }, select: { userId: true, id: true, contactId: true, stage: true, updatedAt: true },
  });
  if (entry && entry.stage !== "WON" && entry.stage !== "LOST") await queueOpenDeals(tx, cfg, entry.userId, [entry]);
}

const tokens = new TokenCache();

/**
 * Publish what is due, oldest first. Each row is claimed by moving its
 * `nextAttemptAt` out by the lease with a compare-and-set on it still being
 * due, so two drains never send one row; a drain that dies holding it leaves
 * it to come due again. Only the claim settles the row: published, retried
 * after `retryDelayMs`, or a dead letter once refused or out of attempts.
 * Dead letters older than 30 days are pruned, and so are published rows.
 */
export async function drainOutbox(
  db: PrismaClient,
  opts: { cfg?: BusConfig | null; deps?: BusDeps; limit?: number; now?: Date } = {},
): Promise<{ published: number; retried: number; dropped: number }> {
  const cfg = opts.cfg === undefined ? busConfig() : opts.cfg;
  const out = { published: 0, retried: 0, dropped: 0 };
  if (!cfg) return out;
  const deps = opts.deps ?? { fetch, now: Date.now, cache: tokens };
  const now = opts.now ?? new Date();
  const old = new Date(now.getTime() - DEAD_LETTER_RETENTION_MS);
  await db.admetosOutbox.deleteMany({ where: { droppedAt: { lt: old } } });
  await db.admetosOutbox.deleteMany({ where: { publishedAt: { lt: old } } });
  const due = await db.admetosOutbox.findMany({
    where: { publishedAt: null, droppedAt: null, nextAttemptAt: { lte: now } },
    orderBy: { createdAt: "asc" },
    take: opts.limit ?? 50,
  });
  for (const row of due) {
    const claimId = randomUUID();
    const claimed = await db.admetosOutbox.updateMany({
      where: { id: row.id, publishedAt: null, droppedAt: null, nextAttemptAt: { lte: now } },
      data: { claimId, nextAttemptAt: new Date(now.getTime() + DELIVERY_POLICY.leaseMs) },
    });
    if (claimed.count !== 1) continue;
    const stored = row.envelope as unknown as Envelope;
    // Every attempt sends the key stored with the row; a row from before keys gets the same derived one each time.
    const envelope = stored.idempotencykey ? stored : { ...stored, idempotencykey: idempotencyKey(stored.type, stored.subject, stored.id) };
    const outcome = await publish(envelope, cfg, deps).catch((err: unknown): { kind: "retry"; reason: string } => ({
      kind: "retry",
      reason: err instanceof Error ? err.name : "error",
    }));
    const attempts = row.attempts + 1;
    const mine = { id: row.id, claimId };
    if (outcome.kind === "ok") {
      await db.admetosOutbox.updateMany({ where: mine, data: { publishedAt: new Date(), attempts, claimId: null, lastError: null } });
      out.published++;
    } else if (outcome.kind === "retry" && attempts < DELIVERY_POLICY.maxAttempts) {
      await db.admetosOutbox.updateMany({
        where: mine,
        data: { attempts, claimId: null, lastError: outcome.reason.slice(0, 500), nextAttemptAt: new Date(now.getTime() + retryDelayMs(attempts)) },
      });
      out.retried++;
    } else {
      await db.admetosOutbox.updateMany({
        where: mine,
        data: { droppedAt: new Date(now.getTime()), attempts, claimId: null, lastError: outcome.reason.slice(0, 500) },
      });
      // One line per dead letter, with its trace. A refusal is never retried: no attempt changes its answer.
      console.warn(`[admetos] dropped ${row.id} trace=${traceIdOf(envelope.traceparent)}: ${outcome.reason}`);
      out.dropped++;
    }
  }
  return out;
}

/**
 * The outbox's dead letters, newest first, in the contract's shape: which
 * event, how many attempts, the last error and when. Never the envelope's
 * data. An operator act, reachable only behind CRON_SECRET.
 */
export async function listDeadLetters(db: PrismaClient, limit = 200): Promise<DeadLetter[]> {
  const rows = await db.admetosOutbox.findMany({
    where: { droppedAt: { not: null } },
    orderBy: { droppedAt: "desc" },
    take: limit,
    select: { id: true, orgId: true, envelope: true, attempts: true, lastError: true, droppedAt: true, redrivenAt: true },
  });
  return rows.map((r) => {
    const e = (r.envelope ?? {}) as Partial<Envelope>;
    return {
      eventId: r.id,
      type: typeof e.type === "string" ? e.type : "unknown",
      ...(typeof e.subject === "string" ? { subject: e.subject } : {}),
      orgid: r.orgId,
      attempts: Math.max(1, r.attempts),
      error: r.lastError ?? "unknown",
      failedAt: r.droppedAt!.getTime(),
      ...(r.redrivenAt ? { redrivenAt: r.redrivenAt.getTime() } : {}),
    };
  });
}

/**
 * Put a dead letter back: due now, with a fresh set of attempts. The envelope
 * is unchanged, so the bus dedupes it if an earlier attempt did land. False
 * when `id` is not a dead letter.
 */
export async function redriveDeadLetter(db: PrismaClient, id: string, now: Date = new Date()): Promise<boolean> {
  const r = await db.admetosOutbox.updateMany({
    where: { id, droppedAt: { not: null } },
    data: { droppedAt: null, attempts: 0, nextAttemptAt: now, claimId: null, redrivenAt: now },
  });
  return r.count === 1;
}
