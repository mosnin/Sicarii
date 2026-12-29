import type { Prisma } from "@/generated/prisma/client";
import type { AiSdrConfig, Sender, Conditions, SetupQuery } from "@/lib/ai-sdr";
import { activeProof, currentKnowledge } from "@/lib/knowledge-store";
import { canStartOutreach, waitingForReplies } from "@/lib/outreach/inbox-readiness";
import { capacityFilter, effectiveDailyCap } from "@/lib/outreach/warmup";
import { startOfLocalDay } from "@/lib/outreach/send-window";
import { OUTREACH_DEFAULTS } from "@/lib/outreach/settings";
import { isResearchConfigured } from "@/lib/research-operations";
import { cacheEnabled } from "./research-execution";

type Tx = Prisma.TransactionClient;
const selection = {
  id: true,
  email: true,
  status: true,
  provider: true,
  campaignIds: true,
  readFailures: true,
  lastSyncedAt: true,
  syncPendingSince: true,
  dailyCap: true,
  warmupStartedAt: true,
  warmupDailyIncrease: true,
  warmupStartSends: true,
} as const;
type Box = Prisma.MailboxGetPayload<{ select: typeof selection }>;
function sender(row: Box, used: number, now: Date): Sender {
  const issue =
    row.status !== "ACTIVE"
      ? "Inactive"
      : row.provider === "AGENTMAIL"
        ? "Requested replies only"
        : row.campaignIds.length
          ? "Limited to campaigns"
          : !canStartOutreach(row, now)
            ? "Refresh inbox"
            : null;
  const cap = effectiveDailyCap(row, now);
  return { id: row.id, email: row.email, issue, cap, used, room: issue ? 0 : Math.max(0, cap - used) };
}
function merge<T extends { id: string }>(a: T[], b: T[]) {
  return [...new Map([...a, ...b].map((v) => [v.id, v])).values()];
}

// One consistent snapshot for the entire selection. The engine remains
// authoritative at send time. This is a bound, with no slot reservation.
export async function conditions(
  tx: Tx,
  userId: string,
  now: Date,
  setups: AiSdrConfig[],
  options?: SetupQuery,
) {
  // Include unsaved selections on the same fresh read. A result found by
  // search must not persist after sender removal or proof withdrawal.
  const selected = [...new Set([...setups.flatMap((q) => q.mailboxIds), ...(options?.previewSenders ?? [])])];
  const proofIds = [...new Set([...setups.flatMap((q) => q.sourceIds), ...(options?.previewSources ?? [])])];
  const where = { userId };
  const s =
    (await tx.outreachSettings.findUnique({
      where,
      select: {
        maxDailySends: true,
        defaultTimezone: true,
        sendingPaused: true,
        sendWindowDays: true,
        sendWindowEnd: true,
        sendWindowStart: true,
        postalAddress: true,
        optOutLine: true,
        agentMayBuy: true,
        agentAccessEnabled: true,
      },
    })) ?? OUTREACH_DEFAULTS;
  const start = startOfLocalDay(now, s.defaultTimezone);
  const usage = await tx.outboundEmail.groupBy({
    by: ["mailboxId"],
    where: {
      userId,
      ...capacityFilter(),
      status: { in: ["SENT", "MAYBE_SENT", "SENDING"] },
      sentAt: { gte: start },
    },
    _count: { _all: true },
  });
  const sent = new Map(usage.map((r) => [r.mailboxId, r._count._all]));
  const used = usage.reduce((sum, r) => sum + r._count._all, 0);
  const picked = selected.length
    ? await tx.mailbox.findMany({
        where: { userId, id: { in: selected } },
        select: selection,
        orderBy: { id: "asc" },
      })
    : [];
  const page = options
    ? await tx.mailbox.findMany({
        where: {
          userId,
          ...(options.senderSearch
            ? { email: { contains: options.senderSearch.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" } }
            : {}),
        },
        select: selection,
        orderBy: [{ email: "asc" }, { id: "asc" }],
        take: 33,
      })
    : [];
  const senders = merge(page.slice(0, 32), picked).map((b) => sender(b, sent.get(b.id) ?? 0, now));
  const policy = await tx.salesResearchPolicy.findUnique({
    where,
    select: {
      dailyMicros: true,
      agentDailyMicros: true,
      maxCallMicros: true,
      revision: true,
    },
  });
  const pending = await waitingForReplies(tx, userId);
  const latest = await currentKnowledge(tx, userId);
  const pinned = proofIds.length ? await activeProof(tx, userId, now, proofIds.length, proofIds) : [];
  const library = options
    ? await activeProof(tx, userId, now, 21, undefined, undefined, options.sourceSearch)
    : [];
  const sources = merge(library.slice(0, 20), pinned);
  const env: Conditions = {
    knowledgeRevision: latest.revision,
    currentSources: sources.map((s) => s.id),
    hasBrief: !!(latest.guidance.positioning && latest.guidance.buyer),
    senders,
    paused: s.sendingPaused,
    pending,
    hasFooter: !!s.postalAddress?.trim() && !!s.optOutLine?.trim(),
    workspaceRoom: Math.max(0, s.maxDailySends - used),
    window: {
      sendWindowDays: s.sendWindowDays,
      sendWindowStart: s.sendWindowStart,
      sendWindowEnd: s.sendWindowEnd,
    },
    connected: isResearchConfigured() && cacheEnabled(),
    agentAccess: s.agentAccessEnabled && s.agentMayBuy,
    allowance: policy
      ? Math.min(policy.maxCallMicros, policy.agentDailyMicros, policy.dailyMicros ?? Infinity)
      : 0,
    checkedAt: now.toISOString(),
  };
  return {
    env,
    sources,
    senderSearch: options?.senderSearch ?? "",
    sourceSearch: options?.sourceSearch ?? "",
    matchedSenders: Math.min(page.length, 32),
    matchedSources: Math.min(library.length, 20),
    moreSenders: page.length > 32,
    moreSources: library.length > 20,
    policy,
    used,
    maxDailySends: s.maxDailySends,
    timezone: s.defaultTimezone,
  };
}
