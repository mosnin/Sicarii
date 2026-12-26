// The Agent screen's data (Card 0020, gap rows 54 and 55): the kill switch,
// whether agents may buy credits, and the call log. Human session only: these
// are REST routes, never MCP tools, so an agent can never turn itself back on.
// Switching access off revokes nothing: keys and OAuth grants stay, and every
// call is refused by checkAgentAccess until a person turns it back on.

import { prisma } from "@/lib/prisma";
import { clampListLimit } from "@/lib/crm-operations";
import { getOutreachSettings, updateOutreachSettings } from "@/lib/outreach/settings";
import { invalidateAgentAccess } from "@/lib/mcp/agent-access";

export async function getAgentAccess(userId: string, opts: { limit?: number; before?: string | null } = {}) {
  const settings = await getOutreachSettings(userId);
  const take = clampListLimit(opts.limit);
  const before = opts.before ? new Date(opts.before) : null;
  const [calls, refusedCount, totalCount] = await Promise.all([
    prisma.agentCallLog.findMany({
      where: { userId, ...(before && !Number.isNaN(before.getTime()) ? { createdAt: { lt: before } } : {}) },
      select: { id: true, actorId: true, actorLabel: true, tool: true, allowed: true, reason: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: take + 1,
    }),
    prisma.agentCallLog.count({ where: { userId, allowed: false } }),
    prisma.agentCallLog.count({ where: { userId } }),
  ]);
  const page = calls.slice(0, take);
  return {
    enabled: settings.agentAccessEnabled,
    mayBuy: settings.agentMayBuy,
    calls: page,
    nextBefore: calls.length > take ? page[page.length - 1].createdAt.toISOString() : null,
    refusedCount,
    totalCount,
  };
}

export async function setAgentAccess(userId: string, input: { enabled?: boolean; mayBuy?: boolean }) {
  const patch: { agentAccessEnabled?: boolean; agentMayBuy?: boolean } = {};
  if (input.enabled !== undefined) patch.agentAccessEnabled = input.enabled;
  if (input.mayBuy !== undefined) patch.agentMayBuy = input.mayBuy;
  const s = await updateOutreachSettings(userId, patch);
  invalidateAgentAccess(userId);
  return { enabled: s.agentAccessEnabled, mayBuy: s.agentMayBuy };
}
