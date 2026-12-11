// The send engine's clock: every 5 minutes, let autopilot approve what passes
// its checks, then send every due APPROVED email (see src/lib/outreach/sender.ts).

import { inngest } from "@/lib/inngest";
import { prisma } from "@/lib/prisma";
import { sendDue } from "@/lib/outreach/sender";
import { autopilotApprovePending } from "@/lib/outreach/outbox-operations";
import { isSecretBoxConfigured } from "@/lib/outreach/secret-box";

export const sendOutreach = inngest.createFunction(
  {
    id: "outreach-send",
    name: "Send approved outreach email",
    triggers: [{ cron: "*/5 * * * *" }],
    // One drain at a time: the claim makes overlap safe, this makes it rare.
    concurrency: { limit: 1 },
  },
  async () => {
    if (!isSecretBoxConfigured()) return { skipped: "MAILBOX_SECRET_KEY not configured" };

    const autopilotTenants = await prisma.outreachSettings.findMany({
      where: { autopilot: true, sendingPaused: false },
      select: { userId: true },
      take: 500,
    });
    let autoApproved = 0;
    let autoHeld = 0;
    for (const { userId } of autopilotTenants) {
      try {
        const r = await autopilotApprovePending(userId);
        autoApproved += r.approved;
        autoHeld += r.held;
      } catch (e) {
        console.error("autopilot approve failed", userId, e);
      }
    }

    const summary = await sendDue();
    return { autoApproved, autoHeld, ...summary };
  },
);

export const outreachSendFunctions = [sendOutreach];
