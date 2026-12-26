// Inbox sync every 10 minutes (Card 0020): reads every ACTIVE mailbox, stores
// new mail and runs the reply handler (src/lib/outreach/inbox-sync.ts). One run
// at a time so two passes never race on the same cursor.

import { backgroundWork } from "@/lib/wallet/context";
import { inngest } from "@/lib/inngest";
import { syncAllMailboxes } from "@/lib/outreach/inbox-sync";

export const syncOutreachInboxes = inngest.createFunction(
  {
    id: "outreach-sync-inboxes",
    name: "Outreach: sync inboxes and handle replies",
    triggers: [{ cron: "*/10 * * * *" }],
    concurrency: { limit: 1 },
  },
  async () => backgroundWork("replies", () => syncAllMailboxes()),
);

export const outreachInboxFunctions = [syncOutreachInboxes];
