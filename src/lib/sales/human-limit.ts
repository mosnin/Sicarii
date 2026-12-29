import { checkRateLimit, retryAfterSeconds, rateLimitedResponse } from "@/lib/rate-limit";
import type { HumanCtx } from "@/lib/outreach/send-routes";
import { OpError } from "@/lib/op-error";

// Read-heavy workflows overlap. Opening a task or an operations incident
// must not consume the only budget available to inspect integration health.
// Map a finite set of known handlers, never raw input, to actor budgets.
export function salesReadLimit(view: string | null) {
  switch (view) {
    case "graph":
      return { bucket: "sales-graph-read", limit: 12 };
    case "operations":
      return { bucket: "sales-ops-read", limit: 30 };
    case "research":
    case "research_plans":
    case "matches":
    case "history":
      return { bucket: "sales-research-read", limit: 60 };
    case "task":
    case "plan":
      return { bucket: "sales-detail-read", limit: 60 };
    default:
      return { bucket: "sales-read", limit: 90 };
  }
}

// Keep the existing workspace counter for paid actions and policy changes,
// including mixed deployments. A member's refusals and unrelated project
// traffic must never spend an administrator's shared checkout allowance.
const work = new Set([
  "create",
  "batch",
  "claim",
  "renew",
  "finish",
  "report",
  "request",
  "propose_research_plan",
]);
export async function salesLimit({ userId, actorId, admin }: HumanCtx, action: string) {
  const pause = action === "pause_research_plan";
  const personal = pause || work.has(action);
  if (!personal && !admin) throw new OpError("Workspace admin required.", 403);
  const key = personal
    ? "outreach-sales-" + (pause ? "pause" : "work") + ":" + userId + ":" + actorId
    : "outreach-sales-write:" + userId;
  const rate = await checkRateLimit(key, pause ? 10 : 40);
  if (rate.success) return;
  const wait = retryAfterSeconds(rate.resetAt);
  return rateLimitedResponse(wait, {
    message: "Try again in " + wait + (wait === 1 ? " second." : " seconds."),
  });
}
