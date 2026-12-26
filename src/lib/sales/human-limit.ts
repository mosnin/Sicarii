import { checkRateLimit, retryAfterSeconds, rateLimitedResponse } from "@/lib/rate-limit";
import type { HumanCtx } from "@/lib/outreach/send-routes";
import { OpError } from "@/lib/op-error";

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
