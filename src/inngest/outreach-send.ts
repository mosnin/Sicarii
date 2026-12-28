import { syncGraph } from "@/lib/sales/graph";
import { observed, observedBatch } from "@/lib/admetos/observability";
// The send engine's clock: every 5 minutes, let autopilot approve what passes
// its checks, then service due deliveries. Separate durable steps keep a
// provider failure from replaying review.

import { inngest } from "@/lib/inngest";
import { reviewDue } from "@/lib/outreach/review-due";
import { deliverDue, recoverMail } from "@/lib/outreach/sender";
import { isSecretBoxConfigured } from "@/lib/outreach/secret-box";

export const sendOutreach = inngest.createFunction(
  {
    id: "outreach-send",
    name: "Send approved outreach email",
    triggers: [{ cron: "*/5 * * * *" }],
    // One drain at a time: the claim makes overlap safe, this makes it rare.
    concurrency: { limit: 1 },
  },
  async ({ step }) => {
    const recovery = await step.run("recover", () => recoverMail());
    if (!isSecretBoxConfigured()) return { ...recovery, skipped: "MAILBOX_SECRET_KEY not configured" };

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
    const delivery = await step.run("deliver", () =>
      observedBatch(
        "scalar.outreach.drain",
        () => deliverDue(),
        (r) => ({
          checked: Object.values(r.outcomes).reduce((a, b) => a + b, 0),
          completed: r.outcomes.sent,
          flagged: r.outcomes.maybe_sent + r.outcomes.held + r.outcomes.failed,
          errors: r.errors,
          interrupted: r.interrupted,
        }),
      ),
    );
    return { ...recovery, autoApproved: policy.autoApproved, autoHeld: policy.autoHeld, policy, ...delivery };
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
