/**
 * Scalar's events on the Admetos bus: written to admetos_outbox right after
 * the change, drained by an Inngest cron (src/inngest/functions.ts). A request
 * never waits on the bus and never fails because of it: enqueueing swallows
 * and logs its own errors, and does nothing at all unless the bus is
 * configured and the account is a workspace mapped to an Admetos org.
 *
 * Personal accounts never publish: their records are not the workspace's.
 */

import type { Prisma, PrismaClient } from "@/generated/prisma/client";

import { childTraceparent, currentTraceparent, traceIdOf } from "./trace";
import { busConfig, publish, RETRY_DELAYS_MS, TokenCache, type BusConfig, type BusDeps } from "./bus";
import {
  buildEnvelope,
  contactEventData,
  dealEventData,
  idempotencyKey,
  type Cause,
  type Envelope,
  type PipelineStage,
  type ScalarEventName,
} from "./objects";

type Db = PrismaClient | Prisma.TransactionClient;

/** The Admetos org an account publishes to, or null. */
export async function orgForTenant(db: Db, cfg: BusConfig, tenantId: string): Promise<string | null> {
  const row = await db.admetosWorkspace.findUnique({ where: { workspaceId: tenantId }, select: { issuer: true, orgId: true } });
  return row && row.issuer === cfg.issuer ? row.orgId : null;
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

export async function dealEnvelope(db: Db, cfg: BusConfig, entryId: string): Promise<Envelope | null> {
  const entry = await db.pipelineEntry.findUnique({
    where: { id: entryId },
    select: { id: true, userId: true, stage: true, amount: true, currency: true, pipelineId: true, contactId: true, updatedAt: true },
  });
  if (!entry || (entry.stage !== "WON" && entry.stage !== "LOST")) return null;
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
    name: entry.stage === "WON" ? "deal.won" : "deal.lost",
    kind: "deal",
    recordId: entry.id,
    at: entry.updatedAt,
    orgId,
    data: dealEventData({
      id: entry.id,
      stage: entry.stage as PipelineStage,
      amount: entry.amount,
      currency: entry.currency,
      pipeline,
      contact: { ...contact, entity },
    }),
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

/** After a contact write. Never throws. */
export async function enqueueContactEvent(
  contactId: string,
  name: "contact.created" | "contact.updated",
): Promise<void> {
  const cfg = busConfig();
  if (!cfg) return;
  try {
    const db = await getPrisma();
    const envelope = await contactEnvelope(db, cfg, contactId, name);
    if (envelope) await writeOutbox(db, envelope);
  } catch (e) {
    console.warn(`[admetos] could not queue ${name} for ${contactId}`, e);
  }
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

/** After a batch of contact writes. One statement per 500 events. Never throws. */
export async function enqueueContactEvents(changes: readonly ContactChange[]): Promise<void> {
  const cfg = busConfig();
  if (!cfg || changes.length === 0) return;
  try {
    const db = await getPrisma();
    const envelopes = await contactEnvelopes(db, cfg, changes);
    for (let i = 0; i < envelopes.length; i += BATCH) await writeOutboxMany(db, envelopes.slice(i, i + BATCH));
  } catch (e) {
    console.warn(`[admetos] could not queue ${changes.length} contact events`, e);
  }
}

/** After a deal's stage changed. Publishes only a move into WON or LOST. Never throws. */
export async function enqueueDealEvent(entryId: string, previousStage: string | null | undefined): Promise<void> {
  const cfg = busConfig();
  if (!cfg) return;
  try {
    const db = await getPrisma();
    const entry = await db.pipelineEntry.findUnique({ where: { id: entryId }, select: { stage: true } });
    if (!entry || entry.stage === previousStage || (entry.stage !== "WON" && entry.stage !== "LOST")) return;
    const envelope = await dealEnvelope(db, cfg, entryId);
    if (envelope) await writeOutbox(db, envelope);
  } catch (e) {
    console.warn(`[admetos] could not queue a deal event for ${entryId}`, e);
  }
}

const tokens = new TokenCache();

/**
 * Publish what is due, oldest first. Transient failures wait and retry up to
 * RETRY_DELAYS_MS.length times; refusals are dropped and kept for reading.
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
  const due = await db.admetosOutbox.findMany({
    where: { publishedAt: null, droppedAt: null, nextAttemptAt: { lte: now } },
    orderBy: { createdAt: "asc" },
    take: opts.limit ?? 50,
  });
  for (const row of due) {
    const stored = row.envelope as unknown as Envelope;
    // Every attempt sends the key stored with the row; a row from before keys gets the same derived one each time.
    const envelope = stored.idempotencykey ? stored : { ...stored, idempotencykey: idempotencyKey(stored.type, stored.subject, stored.id) };
    const outcome = await publish(envelope, cfg, deps);
    if (outcome.kind === "ok") {
      await db.admetosOutbox.update({ where: { id: row.id }, data: { publishedAt: new Date(), attempts: row.attempts + 1 } });
      out.published++;
    } else if (outcome.kind === "retry" && row.attempts < RETRY_DELAYS_MS.length) {
      await db.admetosOutbox.update({
        where: { id: row.id },
        data: {
          attempts: row.attempts + 1,
          lastError: outcome.reason.slice(0, 500),
          nextAttemptAt: new Date(now.getTime() + RETRY_DELAYS_MS[row.attempts]!),
        },
      });
      out.retried++;
    } else {
      await db.admetosOutbox.update({
        where: { id: row.id },
        data: { droppedAt: new Date(), attempts: row.attempts + 1, lastError: outcome.reason.slice(0, 500) },
      });
      // One line per dropped event, with its trace. A safety refusal is never retried: no attempt changes its answer.
      console.warn(`[admetos] dropped ${row.id} trace=${traceIdOf(envelope.traceparent)}: ${outcome.reason}`);
      out.dropped++;
    }
  }
  return out;
}
