// Shared helpers for MCP tool bodies: result shaping, OpError handling, the
// per-tool rate limit, and reading the authenticated tenant + acting agent.
// Extracted from src/app/api/mcp/[transport]/route.ts so tool groups can live
// in their own modules (src/lib/mcp/tools/*) and register on the same server.

import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { checkRateLimit } from "@/lib/rate-limit";
import { withResearchCaller } from "@/lib/sales/research-ledger";
import { withActingAgent } from "@/lib/admetos/corrections";
import { isX402Configured, topUpHint } from "@/lib/x402";
import { BillingError } from "@/lib/wallet/client";
import { OpError } from "@/lib/op-error";

export type McpExtra = { authInfo?: AuthInfo };

export type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
};

export const ok = (data: unknown): ToolResult => ({
  content: [{ type: "text", text: JSON.stringify(data) }],
});
export const fail = (message: string): ToolResult => ({
  content: [{ type: "text", text: message }],
  isError: true,
});

// Read the authenticated user id injected by withMcpAuth.
export function userIdFrom(extra: { authInfo?: AuthInfo }): string {
  const id = (extra.authInfo?.extra as { userId?: string } | undefined)?.userId;
  if (!id) throw new OpError("Unauthorized", 401);
  return id;
}

// The acting agent (API key) behind this session, for Activity attribution in
// team workspaces. Null on OAuth sessions (the human is the tenant there).
export function actorFrom(extra: { authInfo?: AuthInfo }): { id: string; label: string } | null {
  const x = extra.authInfo?.extra as { actorId?: string; actorLabel?: string } | undefined;
  return x?.actorId ? { id: x.actorId, label: x.actorLabel ?? "agent key" } : null;
}

// Turn an OpError into a tool message, appending the x402 top-up pointer when
// the failure is "out of credits" (402) and agent payments are configured, so a
// connected agent can pay its own way and retry instead of stalling.
export function opErrorMessage(e: OpError): string {
  if (e.status === 402 && e instanceof BillingError && e.payment) return JSON.stringify(e.payment);
  if (e.status === 402 && e.wallet === "admetos") {
    return JSON.stringify({
      error: "admetos_wallet_refused",
      code: 402,
      wallet: "admetos",
      message: e.message,
      retryAfterPurchase: false,
    });
  }
  if (e.status === 402) {
    // Structured, machine-actionable out-of-credits contract: an autonomous
    // agent parses this, calls buy_credits (USDC over x402, no human), then
    // retries the exact call that failed.
    if (isX402Configured()) {
      return JSON.stringify({
        error: "insufficient_credits",
        message: e.message,
        code: 402,
        remedy: {
          reason: "Buy more usage yourself with USDC over x402, no human needed.",
          tools: ["buy_credits", "buy_plan", "get_usage"],
          suggestedCall: { tool: "buy_credits", args: { credits: 1000 } },
          retryAfterPurchase: true,
        },
        paymentsConfigured: true,
      });
    }
    const hint = topUpHint();
    if (hint) return `${e.message} ${hint}`;
  }
  return e.message;
}

// Wrap a tool body so OpErrors become clean tool errors instead of 500s.
export async function run(fn: () => Promise<unknown>): Promise<ToolResult> {
  try {
    return ok(await fn());
  } catch (e) {
    if (e instanceof OpError) return fail(opErrorMessage(e));
    console.error("MCP tool error", e);
    return fail("Internal error");
  }
}

// Like run(), but adds a per-user rate limit for tools that hit paid providers
// or fan out writes - external agents hold long-lived keys, so an uncapped paid
// tool is unbounded spend. Durable when Upstash is configured. Passes the
// authenticated userId into the body.
export async function gated(
  extra: { authInfo?: AuthInfo },
  bucket: string,
  limit: number,
  fn: (userId: string) => Promise<unknown>,
): Promise<ToolResult> {
  try {
    const userId = userIdFrom(extra);
    const rate = await checkRateLimit(`mcp:${bucket}:${userId}`, limit, 60_000);
    if (!rate.success) return fail("Rate limit reached for this tool. Please wait a moment and try again.");
    // An Admetos agent's call: the provenance it writes names the agent (ADR 0056).
    const actor = actorFrom(extra);
    return ok(await withActingAgent(actor?.id, () => actor
      ? withResearchCaller({userId,actor:"mcp:"+actor.id},()=>fn(userId))
      : fn(userId)));
  } catch (e) {
    if (e instanceof OpError) return fail(opErrorMessage(e));
    console.error("MCP tool error", e);
    return fail("Internal error");
  }
}

