// The agent kill switch and call log (Card 0020, item 55). Every MCP tool call
// passes through checkAgentAccess: when the tenant has switched agent access
// off (Set up > Agent), every call is refused until a human turns it back on
// from the app. Every call, allowed or refused, is logged to AgentCallLog.
//
// Agents can never flip the switch: there is no MCP tool for it, and the REST
// route that does is human-session only.

import { prisma } from "@/lib/prisma";
import { getOutreachSettings } from "@/lib/outreach/settings";
import { BILLING_TOOLS } from "@/lib/admetos/mcp-tools";

// All replicas consult the durable switch. There is no local stale window.
export function invalidateAgentAccess(userId: string) { void userId; }

/** Why this agent call is refused, or null. Logs the call either way. */
export async function checkAgentAccess(
  userId: string,
  tool: string,
  actor: { id: string; label: string } | null,
): Promise<string | null> {
  let reason: string | null = null;
  try {
    const a = await getOutreachSettings(userId);
    if (!a.agentAccessEnabled) reason = "Agent access is switched off for this workspace. A person can turn it back on in Scalar under Settings, Agent.";
    else if (!a.agentMayBuy && BILLING_TOOLS.has(tool)) reason = "Buying credits or a plan is turned off for agents in this workspace. A person can buy in the app.";
  } catch {
    reason = "Workspace access could not be verified. Retry after settings are available.";
  }
  try {
    void prisma.agentCallLog
      .create({ data: { userId, tool, allowed: reason === null, reason, actorId: actor?.id ?? null, actorLabel: actor?.label ?? null } })
      .catch(() => {});
  } catch {
    // Logging must never break a tool call.
  }
  return reason;
}
