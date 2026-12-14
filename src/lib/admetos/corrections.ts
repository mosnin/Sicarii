/**
 * Corrections (Admetos ADR 0056): a person fixing by hand a field an Admetos
 * agent enriched is an `override` of that agent's work, published as a
 * `claim.graded` event whose verdict is `refuted`, so it reaches the agent's
 * track record in Admetos.
 *
 * Which agent wrote a field is recorded where provenance is written
 * (recordProvenance reads `actingAgent()`); the MCP route runs an Admetos
 * agent's tool call inside `withActingAgent`. A correction counts only when
 * the field still held what the agent wrote, the person's value differs, and
 * it came within the window. The first correction of a record stamps it and
 * queues the event in one transaction, so a record is corrected once.
 *
 * Nothing typed leaves: the statement is fixed, and neither the field, its
 * old value nor the person's value is in the event.
 */

import { AsyncLocalStorage } from "node:async_hooks";

import type { Prisma, PrismaClient } from "@/generated/prisma/client";

import { busConfig, type BusConfig } from "./bus";
import { buildEnvelope, formatUrn, type Envelope } from "./objects";
import { orgForTenant, writeOutbox } from "./outbox";

type Db = PrismaClient | Prisma.TransactionClient;

/* ------------------------------------------------------------------ */
/* who is enriching                                                    */
/* ------------------------------------------------------------------ */

const ADMETOS_AGENT_ACTOR = /^admetos:(agt_[A-Za-z0-9_]{8,64})$/;
const acting = new AsyncLocalStorage<string>();

/** Run `fn` as an Admetos agent's tool call when `actorId` names one (`admetos:agt_...`); otherwise as is. */
export function withActingAgent<T>(actorId: string | null | undefined, fn: () => T): T {
  const m = actorId ? ADMETOS_AGENT_ACTOR.exec(actorId) : null;
  return m ? acting.run(m[1]!, fn) : fn();
}

/** The Admetos agent the current work is for, or null (a person, a Scalar key, the built-in agent, a job). */
export function actingAgent(): string | null {
  return acting.getStore() ?? null;
}

/* ------------------------------------------------------------------ */
/* the event                                                           */
/* ------------------------------------------------------------------ */

/** Contract `CORRECTION_WINDOW_DAYS`. */
export const CORRECTION_WINDOW_DAYS = 30;
const DAY = 86_400_000;

export type CorrectedRecord = { recordType: "contact" | "entity"; recordId: string };

const kindOf = (r: CorrectedRecord) => (r.recordType === "contact" ? "contact" : "company") as "contact" | "company";

/** Contract `correctionClaimId` for Scalar's one kind of correction: a person overriding an agent's enrichment. */
export function correctionClaimUrn(r: CorrectedRecord): string {
  return formatUrn("claim", `correction.override.${kindOf(r)}.${r.recordId}`);
}

/**
 * The `claim.graded` a correction publishes (contracts `correctionClaim`,
 * kind `override`): the claim every enrichment implicitly makes, that it
 * stands, made when the agent wrote the field and refuted by the person.
 */
export function correctionEnvelope(input: {
  record: CorrectedRecord;
  agentId: string;
  workAt: Date;
  at: Date;
  grader: string;
  orgId: string;
}): Envelope {
  const work = formatUrn(kindOf(input.record), input.record.recordId);
  const id = correctionClaimUrn(input.record);
  const claimId = id.slice(id.lastIndexOf(":") + 1);
  const dueAt = new Date(input.workAt.getTime() + CORRECTION_WINDOW_DAYS * DAY).toISOString();
  const statement = "The agent's enrichment stands";
  const claim = {
    version: 1,
    id,
    subject: work,
    claimant: { kind: "agent", id: input.agentId },
    delegation: [],
    statement,
    check: { kind: "attest", attester: { kind: "person", role: "reviewer" } },
    madeAt: input.workAt.toISOString(),
    dueAt,
  };
  const verdict = {
    version: 1,
    claim: id,
    outcome: "refuted",
    grader: { kind: "person", id: input.grader },
    observed: false,
    evidence: [],
    at: input.at.toISOString(),
  };
  return buildEnvelope({
    name: "claim.graded",
    kind: "claim",
    recordId: claimId,
    at: input.at,
    orgId: input.orgId,
    data: {
      object: { is: "claim", title: statement, state: "graded", due: dueAt, outcome: "refuted" },
      links: [{ rel: "about", urn: work, is: kindOf(input.record) === "contact" ? "person" : "organization" }],
      claim,
      verdict,
    },
  });
}

/* ------------------------------------------------------------------ */
/* finding one                                                         */
/* ------------------------------------------------------------------ */

/** What recordProvenance keeps of a value (provenance.ts `snapshot`), to compare a field with what the agent wrote. */
function asSnapshot(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value);
  if (!s.trim()) return null;
  return s.length > 500 ? `${s.slice(0, 497)}...` : s;
}

/**
 * The agent field a person's write corrects: a field the write changed, that
 * an Admetos agent wrote, that still held the agent's value, within the
 * window. The most recent such write, or null.
 */
export function correctedField(
  rows: readonly { field: string; agentId: string | null; valueSnapshot: string | null; retrievedAt: Date }[],
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  at: Date,
): { agentId: string; workAt: Date } | null {
  let found: { agentId: string; workAt: Date } | null = null;
  for (const r of rows) {
    if (!r.agentId || !(r.field in after)) continue;
    const was = asSnapshot(before[r.field]);
    if (was === null || was !== r.valueSnapshot) continue; // someone else changed it since the agent
    if (asSnapshot(after[r.field]) === was) continue; // the person kept the agent's value
    const age = at.getTime() - r.retrievedAt.getTime();
    if (age < 0 || age > CORRECTION_WINDOW_DAYS * DAY) continue;
    if (!found || r.retrievedAt > found.workAt) found = { agentId: r.agentId, workAt: r.retrievedAt };
  }
  return found;
}

/** An Admetos person subject (contract `UserId`). */
const ADMETOS_SUBJECT = /^usr_[A-Za-z0-9]{8,64}$/;
const LOCAL_ID = /^[A-Za-z0-9._~-]{1,128}$/;

/**
 * Who a person is when they grade an agent's work (Admetos ADR 0061, contract
 * `personGrader`): one human is one grader in every product. A person linked
 * to Admetos (`admetos_identities`, written by Sign in with Admetos and its
 * account linking) is their Admetos subject; anyone else is Scalar's own URN
 * for them, `urn:admetos:scalar:member:<user id>`, which only Scalar can
 * resolve. Null when neither can be formed. Never a name or an address.
 */
export function personGrader(userId: string, subject: string | null | undefined): string | null {
  if (subject && ADMETOS_SUBJECT.test(subject)) return subject;
  return LOCAL_ID.test(userId) ? `urn:admetos:scalar:member:${userId}` : null;
}

/**
 * After a person's write to a contact or company (never an agent's: callers
 * call this only on a signed-in person's edit). Stamps the record and queues
 * the event together, once per record; nothing when the bus is off, the
 * account is no Admetos workspace, or nothing the agent wrote was corrected.
 * Never throws.
 */
export async function publishEnrichmentCorrection(
  db: PrismaClient,
  input: CorrectedRecord & { tenantId: string; personUserId: string; before: Record<string, unknown>; after: Record<string, unknown>; at?: Date },
  cfg: BusConfig | null = busConfig(),
): Promise<boolean> {
  if (!cfg) return false;
  try {
    const at = input.at ?? new Date();
    const rows = await db.fieldProvenance.findMany({
      where: { recordType: input.recordType, recordId: input.recordId, agentId: { not: null } },
      select: { field: true, agentId: true, valueSnapshot: true, retrievedAt: true },
    });
    const hit = correctedField(rows, input.before, input.after, at);
    if (!hit) return false;
    const orgId = await orgForTenant(db, cfg, input.tenantId);
    if (!orgId) return false;
    const identity = await db.admetosIdentity.findFirst({
      where: { issuer: cfg.issuer, userId: input.personUserId, erasedAt: null },
      select: { subject: true },
    });
    // Who the person is at Admetos comes from Scalar's own identity link, never from the request (ADR 0061).
    const grader = personGrader(input.personUserId, identity?.subject);
    if (!grader) return false;
    const envelope = correctionEnvelope({ record: input, agentId: hit.agentId, workAt: hit.workAt, at, grader, orgId });
    return await db.$transaction(async (tx) => {
      const where = { id: input.recordId, userId: input.tenantId, enrichmentCorrectedAt: null };
      const stamped =
        input.recordType === "contact"
          ? await tx.contact.updateMany({ where, data: { enrichmentCorrectedAt: at } })
          : await tx.entity.updateMany({ where, data: { enrichmentCorrectedAt: at } });
      if (stamped.count !== 1) return false;
      await writeOutbox(tx, envelope);
      return true;
    });
  } catch (e) {
    console.warn(`[admetos] could not queue a correction for ${input.recordType} ${input.recordId}`, e);
    return false;
  }
}
