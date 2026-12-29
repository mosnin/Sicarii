import { getAuthContext } from "@/lib/auth-utils";
import { BILLING_TOOLS } from "@/lib/admetos/mcp-tools";
import { runAgentCall } from "./agent-access";

// Only concrete, non-streaming tools are registered on the internal assistant.
// Copy the original declaration, including its exact SDK input schema. Refuse
// the whole call on a workspace change rather than silently changing its owner.
type Operation = { execute?: (...args: never[]) => unknown };

export async function verifyInternalCaller(userId: string, actor: string, name: string) {
  try {
    const ctx = await getAuthContext();
    if (ctx.account.id !== userId || "internal:" + ctx.actor.id !== actor)
      return "The active workspace changed. Start a new turn.";
    if (BILLING_TOOLS.has(name) && ctx.workspaceRole !== "admin")
      return "A workspace admin must authorize spending.";
    return null;
  } catch {
    return "The Admetos session is no longer available. Sign in again.";
  }
}

export function guardInternalTools<T extends Record<string, Operation>>(
  userId: string,
  actor: string,
  tools: T,
) {
  return Object.fromEntries(
    Object.entries(tools).map(([tool, definition]) => {
      const execute = definition.execute;
      if (!execute) throw new Error("An internal tool is missing its implementation.");
      return [
        tool,
        {
          ...definition,
          execute: (...args: never[]) =>
            runAgentCall(
              { userId, actor: { id: actor, label: "Scalar" }, surface: "internal", tool },
              () => execute(...args),
              (error) => ({ error }),
              () => verifyInternalCaller(userId, actor, tool),
            ),
        },
      ];
    }),
  ) as T;
}
