// Inngest functions for inbound channels and events (Card 0020): the signed
// webhook drain and the mention sweep. The integrator adds channelsFunctions
// to the served list.

import { inngest } from "@/lib/inngest";
import { deliverDueWebhooks } from "@/lib/channels/webhooks";
import { runDueMentionChecks } from "@/lib/channels/mentions";

// Every minute: POST each due WebhookDelivery, signed, with retries on the
// 1m / 5m / 30m / 2h / 6h / 12h / 24h schedule.
export const deliverWebhooks = inngest.createFunction(
  { id: "deliver-webhooks", name: "Deliver signed webhooks", triggers: [{ cron: "* * * * *" }] },
  async () => deliverDueWebhooks(),
);

// Hourly sweep, each watch checked every 6 hours: search active mention
// watches (HN, GDELT, Reddit, and YouTube / web when configured) and store new
// mentions, deduped by URL. Batches stay small so one run never hits the
// function time limit; watches not reached wait for the next hour.
export const checkMentions = inngest.createFunction(
  { id: "check-mentions", name: "Check brand mentions", triggers: [{ cron: "20 * * * *" }] },
  async () => runDueMentionChecks(),
);

export const channelsFunctions = [deliverWebhooks, checkMentions];
