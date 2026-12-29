// Campaign drafting loop (Card 0020): every 15 minutes, write the next due
// step for active campaign enrollments into the Outbox (PENDING_APPROVAL).
// Nothing here sends. One run at a time, so two runs can never write the
// same step twice.

import { observedBatch } from "@/lib/admetos/observability";
import { inngest } from "@/lib/inngest";
import { runCampaignScheduler } from "@/lib/outreach/campaign-scheduler";

export const writeCampaignDrafts = inngest.createFunction(
  {
    id: "write-campaign-drafts",
    name: "Write due campaign drafts",
    concurrency: { limit: 1 },
    triggers: [{ cron: "7,22,37,52 * * * *" }], // every 15 minutes, off the hour
  },
  async () => {
    if (!process.env.OPENAI_API_KEY) return { skipped: "OPENAI_API_KEY not configured" };
    return observedBatch(
      "scalar.outreach.drafting",
      async () => {
        const { tenantsCapped, ...report } = await runCampaignScheduler();
        return { ...report, capped: tenantsCapped.length };
      },
      (r) => ({
        checked: r.scanned,
        completed: r.written + r.completed,
        flagged: r.stopped + r.unusable,
        errors: r.errors,
        interrupted: r.interrupted,
      }),
    );
  },
);

export const outreachCampaignsFunctions = [writeCampaignDrafts];
