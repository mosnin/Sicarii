// Inbox sync every 10 minutes (Card 0020): reads every ACTIVE mailbox, stores
// new mail and runs the reply handler (src/lib/outreach/inbox-sync.ts). One run
// at a time so two passes never race on the same cursor.

import { observedBatch } from "@/lib/admetos/observability";
import { isSecretBoxConfigured } from "@/lib/outreach/secret-box";
import { inngest } from "@/lib/inngest";
import { retryInbound, syncDueInboxes } from "@/lib/outreach/inbox-sync";

export const syncOutreachInboxes = inngest.createFunction(
  {
    id: "outreach-sync-inboxes",
    name: "Outreach: sync inboxes and handle replies",
    triggers: [{ cron: "*/10 * * * *" }],
    concurrency: { limit: 1 },
  },
  async ({ step }) => {
    const replies = await step.run("replies", () =>
      observedBatch(
        "scalar.outreach.replies",
        () => retryInbound(),
        (r) => ({
          checked: r.attempts,
          completed: r.handled,
          errors: r.failed,
          interrupted: r.interrupted,
        }),
      ),
    );
    if (!isSecretBoxConfigured()) return { replies, skipped: "MAILBOX_SECRET_KEY not configured" };
    const boxes = await step.run("inboxes", () =>
      observedBatch(
        "scalar.outreach.inbox",
        () => syncDueInboxes(),
        (r) => ({
          checked: r.attempts,
          completed: r.read,
          errors: r.failed,
          interrupted: r.interrupted,
        }),
      ),
    );
    return { ...boxes, replies, handled: boxes.handled + replies.handled };
  },
);

export const outreachInboxFunctions = [syncOutreachInboxes];
