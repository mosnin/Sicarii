// All replicas consult the durable switch for every invocation. An agent can
// never change the switch. Only the human admin route can change this policy.
import { withMeterPrincipal } from "@/lib/wallet/context";
import { prisma } from "@/lib/prisma";
import { getOutreachSettings } from "@/lib/outreach/settings";
import { BILLING_TOOLS } from "@/lib/admetos/mcp-tools";
import { observed } from "@/lib/admetos/observability";
import { currentTraceparent, parseTraceparent } from "@/lib/admetos/trace";

export function invalidateAgentAccess(userId: string) {
  void userId;
}

type Principal = { id: string; label: string };
type Decision = "admitted" | "succeeded" | "failed" | "denied";
type Context = {
  userId: string;
  actor: Principal;
  surface: "mcp" | "internal";
  tool: string;
  // These are server policy messages only. Never supply provider errors,
  // untrusted model output, arguments or request data.
  denied?: string | null;
};

export async function accessReason(userId: string, tool: string): Promise<string | null> {
  try {
    const settings = await getOutreachSettings(userId);
    if (!settings.agentAccessEnabled)
      return "Agent access is switched off for this workspace. A person can turn it back on in Scalar under Settings, Agent.";
    if (!settings.agentMayBuy && BILLING_TOOLS.has(tool))
      return "Agent spending is off for this workspace. An admin can review the setting in Scalar.";
    return null;
  } catch {
    return "Workspace access could not be verified. Retry after settings are available.";
  }
}

async function record(c: Context, start: number, outcome: Decision, reason: string | null) {
  try {
    await prisma.agentCallLog.create({
      data: {
        userId: c.userId,
        actorId: c.actor.id,
        actorLabel: c.actor.label,
        tool: c.tool,
        surface: c.surface,
        allowed: outcome !== "denied",
        reason,
        outcome,
        traceId: parseTraceparent(currentTraceparent())?.traceId ?? null,
        durationMs: Math.min(2147483647, Math.max(0, Math.round(performance.now() - start))),
      },
    });
  } catch {
    // A successful external effect must not become a retryable failure if a
    // diagnostic insert fails. Use the tool's receipt to reconcile effects.
    console.warn("scalar.agent_log_unavailable");
  }
}

// Admission applies to one assistant turn. Its tools have separate outcomes.
// A streamed response can continue after the turn has been admitted.
export async function admitTurn(userId: string, actor: Principal) {
  const start = performance.now();
  const reason = await accessReason(userId, "internal_agent");
  await record(
    { userId, actor, surface: "internal", tool: "internal_agent" },
    start,
    reason ? "denied" : "admitted",
    reason,
  );
  return reason;
}

export function failedTool(value: unknown) {
  return (
    !!value &&
    typeof value === "object" &&
    (("isError" in value && value.isError === true) || ("error" in value && Boolean(value.error)))
  );
}

export function runAgentCall<T, R>(
  c: Context,
  execute: () => T | Promise<T>,
  refuse: (reason: string) => R,
  refresh?: () => Promise<string | null>,
) {
  const span = (c.surface === "internal" ? "scalar.agent." : "scalar.mcp.") + c.tool;
  return observed(span, async () => {
    const start = performance.now();
    let outcome: Decision = "failed";
    let reason: string | null = null;
    try {
      reason = c.denied ?? (refresh ? await refresh() : null) ?? (await accessReason(c.userId, c.tool));
      if (reason) {
        outcome = "denied";
        return refuse(reason);
      }
      const result = await withMeterPrincipal(
        {userId:c.userId,actor:c.surface==="mcp"?"mcp:"+c.actor.id:c.actor.id,surface:c.surface},execute
      );
      outcome = failedTool(result) ? "failed" : "succeeded";
      return result;
    } finally {
      await record(c, start, outcome, reason);
    }
  });
}
