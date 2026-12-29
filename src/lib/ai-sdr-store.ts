import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { AiSdrConfig as Row } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import {
  aiSdrReadiness,
  setupEdit,
  setupQuery,
  setupSelection,
  researchTerms,
  type SetupEdit,
  type AiSdrConfig,
} from "@/lib/ai-sdr";
import { lockBriefVersion, lockKnowledge } from "@/lib/knowledge-store";
import { databaseNow } from "@/lib/sales/work-dispatch";
import { workAccess } from "@/lib/sales/authority";
import { fingerprint } from "@/lib/sales/research-ledger";
import { changed, issuer } from "@/lib/sales/plans/context";
import { proposeInTx, planOrg, type Caller, type Tx } from "@/lib/sales/plans/control";
import { conditions } from "@/lib/sales/sdr-capacity";
import { parseTerms, checkLinks } from "@/lib/sales/sdr-proof";
import { shareCapacity } from "@/lib/sales/shared-capacity";
import { readSnapshot } from "@/lib/sales/snapshot";

const scope = (userId: string, orgId: string) => ({ userId, orgId, issuer: issuer() });
const planSelect = { id: true, status: true, revision: true, projectId: true, completed: true } as const;
const unavailable = () => new OpError("Setup unavailable in this workspace.", 404);
const conflict = () => new OpError("The setup changed. Check the current revision before continuing.", 409);
async function visible(tx: Tx, c: Caller, tool: "sales_sdr" | "sales_sdr_capacity" = "sales_sdr") {
  const { binding } = await workAccess(tx, c, { tool });
  if (!binding || binding.issuer !== issuer() || !issuer())
    throw new OpError("Original Admetos workspace unavailable.", 403);
  return scope(c.userId, binding.orgId);
}
function verify(row: Row) {
  const q = parseTerms(row.terms);
  if (q.name !== row.name || q.state !== row.state) throw conflict();
  return q;
}
const reviewSchema = z.object({
  checkedAt: z.iso.datetime(),
  workspaceRoom: z.number().int(),
  room: z.number().int(),
  policyRevision: z.number().int().nullable(),
  allowance: z.number().int(),
  senders: z.array(
    z.object({ id: z.uuid(), cap: z.number().int(), room: z.number().int(), issue: z.string().nullable() }),
  ),
  sources: z.array(z.object({ id: z.uuid(), expiresAt: z.iso.datetime() })),
  checks: z.array(z.string()),
});
type Review = z.infer<typeof reviewSchema>;
function reviewOf(raw: unknown) {
  const r = z.object({ review: reviewSchema }).safeParse(raw);
  return r.success ? r.data.review : null;
}

export async function getAiSdrWorkspace(c: Caller, input: unknown = {}, compact = false) {
  const parsed = setupQuery.safeParse(input);
  if (!parsed.success || (parsed.data.id && (parsed.data.before || parsed.data.take || parsed.data.archived)))
    throw new OpError("Check setup filters.");
  const q = parsed.data;
  return readSnapshot(async (tx) => {
    const base = await visible(tx, c);
    const where = { ...base, ...(q.id ? { id: q.id } : { state: q.archived ? "ARCHIVED" : "DRAFT" }) };
    const cursor = q.before
      ? await tx.aiSdrConfig.findFirst({
          where: { ...base, id: q.before },
          select: { id: true, createdAt: true },
        })
      : null;
    if (q.before && !cursor) throw unavailable();
    const take = q.id ? 1 : (q.take ?? 10);
    const rows = await tx.aiSdrConfig.findMany({
      where: {
        ...where,
        ...(cursor
          ? {
              OR: [
                { createdAt: { lt: cursor.createdAt } },
                { createdAt: cursor.createdAt, id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: take + 1,
      include: { plan: { select: planSelect } },
    });
    if (q.id && !rows.length) throw unavailable();
    const page = rows.slice(0, take);
    const configs = page.map(verify);
    const now = await databaseNow(tx);
    const context = await conditions(tx, c.userId, now, configs, compact ? undefined : q);
    const history =
      q.id && !compact
        ? await tx.aiSdrRevision.findMany({
            where: { configId: q.id, userId: c.userId },
            orderBy: { revision: "desc" },
            take: 20,
            select: { revision: true, actor: true, action: true, createdAt: true, planId: true, terms: true },
          })
        : [];
    const items = page.map((r, i) => ({
      id: r.id,
      config: configs[i],
      revision: r.revision,
      plan: r.plan,
      editable: !r.plan || ["complete", "closed"].includes(r.plan.status),
      updatedAt: r.updatedAt.toISOString(),
      readiness: aiSdrReadiness(configs[i], context.env),
    }));
    return {
      items,
      ...context,
      next: rows.length > take ? page.at(-1)!.id : null,
      history: history.map((h) => ({
        revision: h.revision,
        action: h.action,
        planId: h.planId,
        yours: h.actor === c.actor,
        savedAt: h.createdAt.toISOString(),
        review: reviewOf(h.terms),
      })),
    };
  });
}

async function changeAccess(tx: Tx, c: Caller, action: SetupEdit["action"]) {
  if (action === "propose" && !c.actor.startsWith("human:")) {
    const org = await planOrg(tx, c);
    await lockBriefVersion(tx, c.userId);
    return org;
  }
  return lockKnowledge(tx, c);
}
const receipt = (configId: string, revision: number, planId: string | null, replayed: boolean) => ({
  id: configId,
  revision,
  planId,
  replayed,
});
export async function editAiSdrSetup(c: Caller, raw: unknown) {
  const parsed = setupEdit.safeParse(raw);
  if (!parsed.success) throw new OpError("Check the setup fields, retry key and current revision.");
  const input = parsed.data;
  const { userId, actor } = c;
  const { action, key: requestKey } = input;
  const requestHash = fingerprint({ actor, input });
  return prisma.$transaction(async (tx) => {
    const orgId = await changeAccess(tx, c, action);
    const base = scope(userId, orgId);
    const previous = await tx.aiSdrRevision.findUnique({
      where: { userId_requestKey: { userId, requestKey } },
      select: {
        requestHash: true,
        revision: true,
        planId: true,
        configId: true,
        config: { select: { issuer: true, orgId: true } },
      },
    });
    if (previous) {
      if (previous.config.issuer !== base.issuer || previous.config.orgId !== orgId) throw unavailable();
      if (previous.requestHash !== requestHash)
        throw new OpError("Retry key already used for another change.", 409);
      return receipt(previous.configId, previous.revision, previous.planId, true);
    }
    const row =
      input.action === "create"
        ? null
        : await tx.aiSdrConfig.findFirst({
            where: { ...base, id: input.id },
            include: { plan: { select: planSelect } },
          });
    let config: AiSdrConfig;
    if (input.action === "create") {
      config = input.config;
    } else {
      if (!row) throw unavailable();
      if (input.revision !== row.revision) throw conflict();
      if (row.plan && !["closed", "complete"].includes(row.plan.status))
        throw new OpError("Close or finish the linked research plan before changing this setup.", 409);
      if ((row.state === "ARCHIVED") !== (action === "restore"))
        throw new OpError("Check the current archive state.", 409);
      config = input.action === "save" ? input.config : verify(row);
      if (action === "archive") config = { ...config, state: "ARCHIVED" };
      if (action === "restore") config = { ...config, state: "DRAFT" };
    }
    if (action !== "archive" && config.state !== "DRAFT") throw new OpError("Use the archive action.");
    const revision = (row?.revision ?? 0) + 1;
    const configId = row?.id ?? randomUUID();
    const pins = action === "archive" || action === "restore" ? null : await checkLinks(tx, userId, config);
    let planId: string | null = null,
      review: Review | null = null;
    if (action === "propose") {
      const spec = researchTerms(config);
      const now = await databaseNow(tx);
      const { env, sources, policy } = await conditions(tx, userId, now, [config]);
      const result = aiSdrReadiness(config, env);
      if (!result.canPropose)
        throw new OpError("Check the target, discovery limit and current evidence before submitting.", 409);
      review = {
        checkedAt: env.checkedAt,
        workspaceRoom: env.workspaceRoom,
        room: result.room,
        policyRevision: policy?.revision ?? null,
        allowance: env.allowance,
        senders: env.senders.map(({ id, cap, room, issue }) => ({ id, cap, room, issue })),
        sources: sources.map(({ id, expiresAt }) => ({ id, expiresAt })),
        checks: result.checks.filter((v) => !v.ok).map((v) => v.key),
      };
      const plan = await proposeInTx(tx, c, { ...spec, key: "sdr:" + randomUUID() });
      if (plan.replayed) throw conflict();
      planId = plan.id;
    }
    const values = { terms: config, state: config.state, name: config.name, planId, revision };
    if (!row) {
      await tx.aiSdrConfig.create({ data: { id: configId, ...base, ...values } });
    } else {
      const result = await tx.aiSdrConfig.updateMany({
        where: { ...base, id: configId, revision: row.revision },
        data: values,
      });
      if (result.count !== 1) throw conflict();
    }
    await tx.aiSdrRevision.create({
      data: {
        userId,
        configId,
        revision,
        actor,
        action,
        terms: { config, pins, review },
        planId,
        requestKey,
        requestHash,
      },
    });
    await changed(tx, userId);
    return receipt(configId, revision, planId, false);
  });
}

export function createAiSdrConfig(c: Caller, input: { key: string; config: AiSdrConfig }) {
  return editAiSdrSetup(c, { ...input, action: "create" });
}
export function updateAiSdrConfig(
  c: Caller,
  input: { key: string; config: AiSdrConfig; id: string; revision: number },
) {
  return editAiSdrSetup(c, { ...input, action: "save" });
}

export async function modelCapacity(c: Caller, raw: unknown) {
  const selection = setupSelection.safeParse(raw);
  if (!selection.success) throw new OpError("Choose 1 to 64 different current setups.");
  const requested = selection.data.setups;
  return readSnapshot(async (tx) => {
    const base = await visible(tx, c, "sales_sdr_capacity");
    const rows = await tx.aiSdrConfig.findMany({
      where: { ...base, state: "DRAFT", id: { in: requested.map((s) => s.id) } },
      orderBy: { id: "asc" },
    });
    if (
      rows.length !== requested.length ||
      rows.some((r) => !requested.some((v) => v.id === r.id && v.revision === r.revision))
    )
      throw conflict();
    const configs = rows.map(verify);
    const { env, maxDailySends, used, timezone } = await conditions(
      tx,
      c.userId,
      await databaseNow(tx),
      configs,
    );
    const restricted = env.paused || env.pending || !env.hasFooter;
    const demand = configs.map((config, i) => {
      const ready = aiSdrReadiness(config, env);
      const available = ready.window.next && ready.checks.find((v) => v.key === "current")?.ok;
      return {
        id: rows[i].id,
        target: config.dailySendLimit,
        mailboxIds: available ? config.mailboxIds : [],
      };
    });
    const capacity = shareCapacity(demand, env.senders, restricted ? 0 : env.workspaceRoom);
    return {
      ...capacity,
      checkedAt: env.checkedAt,
      maxDailySends,
      used,
      timezone,
      paused: env.paused,
      pending: env.pending,
      hasFooter: env.hasFooter,
      rows: capacity.rows.map((r, i) => ({ ...r, name: configs[i].name, revision: rows[i].revision })),
    };
  });
}
