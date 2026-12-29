import { syncGraph } from "@/lib/sales/graph";
import { observed, observedBatch } from "@/lib/admetos/observability";
// The send engine's clock: every 5 minutes, let autopilot approve what passes
// its checks, then service due deliveries. Separate durable steps keep a
// provider failure from replaying review.

import { inngest } from "@/lib/inngest";
import { reviewDue } from "@/lib/outreach/review-due";
import { deliverDue, recoverMail } from "@/lib/outreach/sender";
import { isSecretBoxConfigured } from "@/lib/outreach/secret-box";

import { deliveryLanes } from "@/lib/deployment";
import { validatePlan } from "@/lib/outreach/partitions";
import { planDelivery } from "@/lib/outreach/rotation";
import type { RowOutcome } from "@/lib/outreach/sender";

const registered = deliveryLanes();

export const sendOutreach = inngest.createFunction(
  {
    id: "outreach-send",
    name: "Send approved outreach email",
    triggers: [{ cron: "*/5 * * * *" }],
    // One active clock run. Each step owns disjoint workspace IDs.
    // Overlap across releases is still guarded by the row reservation.
    singleton: { mode: "skip" },
    concurrency: { limit: registered ?? 1 },
  },
  async ({ step }) => {
    const recovery = await step.run("recover", () => recoverMail());
    if (!isSecretBoxConfigured()) return { ...recovery, skipped: "MAILBOX_SECRET_KEY not configured" };

    if (!registered || deliveryLanes() !== registered)
      throw new Error("Check SCALAR_DELIVERY_LANES and resync the application.");
    const policy = await step.run("review", () =>
      observedBatch(
        "scalar.outreach.policy",
        () => reviewDue(),
        (r) => ({
          checked: r.autoApproved + r.autoHeld,
          completed: r.autoApproved,
          flagged: r.autoHeld,
          errors: r.errors,
          interrupted: r.interrupted,
        }),
      ),
    );
    const plan = await step.run("delivery-plan", () => planDelivery(registered));
    validatePlan(plan, registered);
    const parts = await Promise.all(
      plan.active.map((index) =>
        step.run(plan.count === 1 ? "deliver" : `deliver-${plan.count}-${index}`, () =>
          observedBatch(
            "scalar.outreach.drain",
            () => deliverDue({}, { index, count: plan.count }),
            (r) => ({
              checked: Object.values(r.outcomes).reduce((a, b) => a + b, 0),
              completed: r.outcomes.sent,
              flagged: r.outcomes.maybe_sent + r.outcomes.held + r.outcomes.failed,
              errors: r.errors,
              interrupted: r.interrupted,
            }),
          ),
        ),
      ),
    );
    const outcomes: Record<RowOutcome, number> = {
      sent: 0,
      held: 0,
      failed: 0,
      maybe_sent: 0,
      waiting: 0,
      skipped: 0,
    };
    let tenants = 0,
      pausedTenants = 0,
      errors = 0,
      resumed = 0,
      exhausted = 0;
    for (const part of parts) {
      tenants += part.tenants;
      pausedTenants += part.pausedTenants;
      errors += part.errors;
      resumed += part.resumed ?? 0;
      if (part.interrupted) exhausted++;
      for (const key of Object.keys(outcomes) as RowOutcome[]) outcomes[key] += part.outcomes[key];
    }
    return {
      ...recovery,
      autoApproved: policy.autoApproved,
      autoHeld: policy.autoHeld,
      policy,
      outcomes,
      tenants,
      pausedTenants,
      errors,
      resumed,
      interrupted: exhausted > 0,
      exhausted,
      active: parts.length,
      lanes: plan.count,
    };
  },
);

const projectWork = inngest.createFunction(
  {
    id: "sales-graph",
    name: "Project sales work to Neo4j",
    triggers: [{ cron: "*/5 * * * *" }],
    concurrency: { limit: 1 },
  },
  async () =>
    process.env.NEO4J_URI ? observed("scalar.graph.sync", syncGraph) : { skipped: "Graph disabled" },
);

export const outreachSendFunctions = [sendOutreach, projectWork];
