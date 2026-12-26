// Campaign drafting loop (Card 0020): every 15 minutes, write the next due
// step for active campaign enrollments into the Outbox (PENDING_APPROVAL).
// Nothing here sends. One run at a time, so two runs can never write the
// same step twice.

import { backgroundWork } from "@/lib/wallet/context";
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
    return backgroundWork("campaigns", () => runCampaignScheduler());
  },
);

export const outreachCampaignsFunctions = [writeCampaignDrafts];
