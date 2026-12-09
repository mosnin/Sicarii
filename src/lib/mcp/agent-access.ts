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

const CACHE_MS = 5_000;
const cache = new Map<string, { at: number; enabled: boolean; mayBuy: boolean }>();

async function access(userId: string) {
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit;
  const s = await getOutreachSettings(userId);
  const v = { at: Date.now(), enabled: s.agentAccessEnabled, mayBuy: s.agentMayBuy };
  cache.set(userId, v);
  return v;
}

/** Forget the cached switch for a tenant (call after a human flips it). */
export function invalidateAgentAccess(userId: string): void {
  cache.delete(userId);
}

/** Why this agent call is refused, or null. Logs the call either way. */
export async function checkAgentAccess(
  userId: string,
  tool: string,
  actor: { id: string; label: string } | null,
): Promise<string | null> {
  let reason: string | null = null;
  try {
    const a = await access(userId);
    if (!a.enabled) reason = "Agent access is switched off for this workspace. A person can turn it back on in Scalar under Settings, Agent.";
    else if (!a.mayBuy && BILLING_TOOLS.has(tool)) reason = "Buying credits or a plan is turned off for agents in this workspace. A person can buy in the app.";
  } catch (e) {
    // The settings table may not exist yet (schema not deployed): fail open,
    // exactly as before this switch existed, but say so in the server log.
    if (process.env.NODE_ENV !== "test") console.error("agent access check failed", e);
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
