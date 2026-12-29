import { randomUUID } from "node:crypto";
import type { Prisma, SalesSource } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import {
  checkClaims,
  guidanceFields,
  emptyGuidance,
  knowledgeDocumentSchema,
  knowledgeForOutreach,
  currentProof,
  saveKnowledge,
  verifyClaims,
  type KnowledgeEdit,
  type Proof,
} from "@/lib/knowledge";
import { readSnapshot } from "@/lib/sales/snapshot";
import { workAccess } from "@/lib/sales/authority";
import type { Caller } from "@/lib/sales/work";
import { databaseNow } from "@/lib/sales/work-dispatch";
import { authorizedOrg, fingerprint } from "@/lib/sales/research-ledger";
import { changed, issuer } from "@/lib/sales/plans/context";

type Tx = Prisma.TransactionClient;
export class KnowledgeConflict extends OpError {
  constructor() {
    super("Knowledge changed. Review the latest version before saving.", 409);
  }
}

// Keep the lock order identical for brief, proof and proposal changes.
// Shared membership lock first. No remote calls inside the transaction.
export async function lockKnowledge(tx: Tx, c: Caller) {
  const orgId = await authorizedOrg(tx, c, true);
  await lockBriefVersion(tx, c.userId);
  return orgId;
}

export async function lockBriefVersion(tx: Tx, userId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"scalar:knowledge:" + userId},0))`;
}

export async function readAccess(tx: Tx, c: Caller) {
  const { binding } = await workAccess(tx, c, { tool: "sales_sources" });
  if (!binding || !issuer() || binding.issuer !== issuer())
    throw new OpError("Original Admetos workspace unavailable.", 403);
  return binding.orgId;
}

function proof(row: SalesSource): Proof {
  return {
    id: row.id,
    statement: row.statement,
    url: row.url,
    approved: row.approvedBy.startsWith("human:") && row.approvedBy.length > 6,
    reviewedAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

function eligible(userId: string, now: Date) {
  return {
    userId,
    revokedAt: null,
    expiresAt: { gt: now },
    createdAt: { lte: now },
    approvedBy: { startsWith: "human:" },
  };
}
const newest = [{ createdAt: "desc" }, { id: "desc" }] as const;

export async function activeProof(
  tx: Tx,
  userId: string,
  now: Date,
  take = 30,
  ids?: string[],
  before?: string,
  search?: string,
) {
  const anchor = before
    ? await tx.salesSource.findFirst({ where: { userId, id: before }, select: { createdAt: true, id: true } })
    : null;
  if (before && !anchor) throw new OpError("Refresh the source list.", 409);
  const rows = await tx.salesSource.findMany({
    where: {
      ...eligible(userId, now),
      ...(ids ? { id: { in: ids } } : {}),
      ...(search
        ? { statement: { contains: search.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" as const } }
        : {}),
      ...(anchor
        ? {
            OR: [
              { createdAt: { lt: anchor.createdAt } },
              { createdAt: anchor.createdAt, id: { lt: anchor.id } },
            ],
          }
        : {}),
    },
    orderBy: [...newest],
    take,
  });
  return rows.map(proof).filter((s) => currentProof(s, +now));
}
export async function currentKnowledge(tx: Tx, userId: string) {
  const latest = await tx.knowledgeRevision.findFirst({
    where: { userId },
    orderBy: { revision: "desc" },
    select: { revision: true, createdAt: true, document: true },
  });
  return {
    revision: latest?.revision ?? 0,
    savedAt: latest?.createdAt.toISOString() ?? null,
    guidance: latest ? knowledgeDocumentSchema.parse(latest.document) : emptyGuidance(),
  };
}
async function snapshot(tx: Tx, userId: string, now: Date, take: number, before?: string) {
  const { revision, savedAt, guidance } = await currentKnowledge(tx, userId);
  const legacy = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { productContext: true } });
  const sources = await activeProof(tx, userId, now, take, undefined, before);
  return {
    revision,
    savedAt,
    document: { ...guidance, sources, legacyContext: legacy.productContext ?? "" },
  };
}

// Writer is an internal job that already owns the contact and workspace.
// Return a bounded string. Never return an old revision to a model.
export function writerKnowledge(userId: string, actor?: string) {
  return readSnapshot(async (tx) => {
    if (actor) await readAccess(tx, { userId, actor });
    const now = await databaseNow(tx);
    const data = await snapshot(tx, userId, now, 5);
    return knowledgeForOutreach(data, Math.max(+now, Date.now())) || null;
  });
}
export function getKnowledgeSnapshot(c: Caller, before?: number, sourceBefore?: string) {
  return readSnapshot(async (tx) => {
    await readAccess(tx, c);
    const now = await databaseNow(tx);
    const data = await snapshot(tx, c.userId, now, 31, sourceBefore);
    const nextSource = data.document.sources.length > 30 ? data.document.sources[29].id : null;
    data.document.sources = data.document.sources.slice(0, 30);
    const history = await tx.knowledgeRevision.findMany({
      where: { userId: c.userId, ...(before ? { revision: { lt: before } } : {}) },
      orderBy: { revision: "desc" },
      take: 11,
      select: { revision: true, createdAt: true, action: true, sourceId: true, actor: true, document: true },
    });
    const ids = history.flatMap((h) => (h.sourceId ? [h.sourceId] : []));
    const archived = ids.length
      ? await tx.salesSource.findMany({
          where: { userId: c.userId, id: { in: ids } },
          select: { id: true, statement: true },
        })
      : [];
    return {
      ...data,
      nextSource,
      checkedAt: now.toISOString(),
      history: history.slice(0, 10).map(({ revision, createdAt, action, sourceId, actor, document }, i) => {
        const current = knowledgeDocumentSchema.parse(document);
        const previous = history[i + 1]
          ? knowledgeDocumentSchema.parse(history[i + 1].document)
          : emptyGuidance();
        const changes = guidanceFields.flatMap(([key, label]) =>
          current[key] === previous[key] ? [] : [{ label, from: previous[key], to: current[key] }],
        );
        return {
          revision,
          savedAt: createdAt.toISOString(),
          action,
          sourceId,
          archivedStatement: archived.find((x) => x.id === sourceId)?.statement ?? null,
          changes,
          yours: actor === c.actor,
        };
      }),
      next: history.length > 10 ? history[9].revision : null,
    };
  });
}

export async function verifyKnowledgeClaims(c: Caller, raw: unknown) {
  const input = verifyClaims.safeParse(raw);
  if (!input.success)
    throw new OpError("Check up to 20 statements with their source IDs and the current revision.");
  return readSnapshot(async (tx) => {
    await readAccess(tx, c);
    const { revision } = await currentKnowledge(tx, c.userId);
    if (revision !== input.data.expectedRevision) throw new KnowledgeConflict();
    const now = await databaseNow(tx);
    const found = await activeProof(
      tx,
      c.userId,
      now,
      20,
      input.data.claims.map((x) => x.sourceId),
    );
    return { revision, ...checkClaims(input.data, found, +now) };
  });
}

type Legacy =
  | { action: "publish"; source: Extract<KnowledgeEdit, { action: "publish" }>["source"] }
  | { action: "revoke"; id: string };
export function saveLegacyProof(c: Caller, request: Legacy) {
  return write(c, { ...request, key: randomUUID(), expectedRevision: null });
}

export function saveKnowledgeSnapshot(c: Caller, raw: unknown) {
  const input = saveKnowledge.safeParse(raw);
  if (!input.success) throw new OpError("Check the revision, retry key and knowledge fields.");
  return write(c, input.data);
}

async function write(c: Caller, input: KnowledgeEdit | (Legacy & { key: string; expectedRevision: null })) {
  const { userId, actor } = c;
  const requestHash = fingerprint({ actor, input });
  const { key: requestKey, action } = input;
  return prisma.$transaction(async (tx) => {
    await lockKnowledge(tx, c);
    const prior = await tx.knowledgeRevision.findUnique({
      where: { userId_requestKey: { userId, requestKey } },
      select: { requestHash: true, revision: true, sourceId: true },
    });
    if (prior) {
      if (prior.requestHash !== requestHash)
        throw new OpError("Retry key already used for another change.", 409);
      return { revision: prior.revision, sourceId: prior.sourceId, replayed: true };
    }
    const latest = await currentKnowledge(tx, userId);
    if (input.expectedRevision !== null && input.expectedRevision !== latest.revision)
      throw new KnowledgeConflict();
    const now = await databaseNow(tx);
    let sourceId: string | null = null;
    if (input.action === "publish") {
      const { url, statement, days } = input.source;
      const { id } = await tx.salesSource.create({
        data: {
          userId,
          approvedBy: actor,
          url,
          statement,
          createdAt: now,
          expiresAt: new Date(+now + days * 86400000),
        },
        select: { id: true },
      });
      sourceId = id;
    } else if (input.action === "revoke") {
      const result = await tx.salesSource.updateMany({
        where: { id: input.id, userId, revokedAt: null },
        data: { revokedAt: now },
      });
      if (!result.count) throw new OpError("This source is unavailable or already withdrawn.", 409);
      sourceId = input.id;
    }
    const revision = latest.revision + 1;
    await tx.knowledgeRevision.create({
      data: {
        userId,
        actor,
        action,
        revision,
        createdAt: now,
        sourceId,
        requestKey,
        requestHash,
        document: input.action === "save" ? input.document : latest.guidance,
      },
    });
    await changed(tx, userId);
    return { revision, sourceId, replayed: false };
  });
}
