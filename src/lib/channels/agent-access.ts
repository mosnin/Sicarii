// The Agent screen's data (Card 0020, gap rows 54 and 55): the kill switch,
// whether agents may buy credits, and the call log. Human session only: these
// are REST routes, never MCP tools, so an agent can never turn itself back on.
// Switching access off revokes nothing: keys and OAuth grants stay, and every
// call is refused by runAgentCall until a person turns it back on.

import { prisma } from "@/lib/prisma";
import { clampListLimit } from "@/lib/crm-operations";
import type { AuthContext } from "@/lib/auth-utils";
import { OpError } from "@/lib/op-error";
import { getOutreachSettings, changeWorkspaceSettings } from "@/lib/outreach/settings";
import { invalidateAgentAccess } from "@/lib/mcp/agent-access";

export async function getAgentAccess(
  userId: string,
  opts: { limit?: number; before?: string | null; admin?: boolean } = {},
) {
  const settings = await getOutreachSettings(userId);
  const take = clampListLimit(opts.limit);
  // Older clients send an ISO instant. New cursors include the last ID
  // so calls with the same millisecond can straddle a page boundary.
  const [instant, id, extra] = (opts.before || "").split("~");
  const before = instant ? new Date(instant) : null;
  if (
    opts.before &&
    (extra !== undefined ||
      !before ||
      !Number.isFinite(before.getTime()) ||
      (id !== undefined && !/^[A-Za-z0-9_-]{1,128}$/.test(id)))
  )
    throw new OpError("Invalid agent log cursor.", 400);
  const [calls, refusedCount, totalCount] = await Promise.all([
    prisma.agentCallLog.findMany({
      where: {
        userId,
        ...(before
          ? id
            ? { OR: [{ createdAt: { lt: before } }, { createdAt: before, id: { lt: id } }] }
            : { createdAt: { lt: before } }
          : {}),
      },
      select: {
        id: true,
        actorId: true,
        actorLabel: true,
        tool: true,
        allowed: true,
        reason: true,
        surface: true,
        outcome: true,
        durationMs: true,
        ...(opts.admin ? { traceId: true } : {}),
        createdAt: true,
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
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
    nextBefore:
      calls.length > take
        ? page[page.length - 1].createdAt.toISOString() + "~" + page[page.length - 1].id
        : null,
    refusedCount,
    totalCount,
  };
}

export async function setAgentAccess(ctx: AuthContext, input: { enabled?: boolean; mayBuy?: boolean }) {
  const patch: { agentAccessEnabled?: boolean; agentMayBuy?: boolean } = {};
  if (input.enabled !== undefined) patch.agentAccessEnabled = input.enabled;
  if (input.mayBuy !== undefined) patch.agentMayBuy = input.mayBuy;
  const userId = ctx.account.id;
  const s = await changeWorkspaceSettings(ctx, patch);
  invalidateAgentAccess(userId);
  return { enabled: s.agentAccessEnabled, mayBuy: s.agentMayBuy };
}
