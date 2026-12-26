import {syncGraph} from "@/lib/sales/graph";
import {observed} from "@/lib/admetos/observability";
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

    const summary = await observed("scalar.outreach.drain",()=>sendDue());
    return { autoApproved, autoHeld, ...summary };
  },
);

const projectWork = inngest.createFunction({
  id:"sales-graph",
  name:"Project sales work to Neo4j",
  triggers:[{cron:"*/5 * * * *"}],
  concurrency:{limit:1},
},async()=>process.env.NEO4J_URI ? observed("scalar.graph.sync",syncGraph) : {skipped:"Graph disabled"});

export const outreachSendFunctions = [sendOutreach,projectWork];
