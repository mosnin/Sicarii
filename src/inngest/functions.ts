// Inngest background functions - scheduled research + intent scans.
// Runs every hour; processes all due monitors/schedules for all users.

import { inngest } from "@/lib/inngest";
import { prisma } from "@/lib/prisma";
import { isExaConfigured } from "@/lib/exa";
import { runScheduledResearch } from "@/lib/scheduled-research";
import { claimSlot } from "@/lib/schedule-ticks";
import { notifyTaskWebhook } from "@/lib/notify";
import { runIntentMonitorOnce } from "@/lib/radar-run";
import { runAutopilotPlanOnce } from "@/lib/autopilot-run";
import { OpError } from "@/lib/op-error";
import { claimAutopilotTick } from "@/lib/autopilot-operations";
import { backgroundWork } from "@/lib/wallet/context";
import { consumerConfig } from "@/lib/admetos/bus";
import { pruneRateWindows } from "@/lib/rate-windows";
import { sweepMeters } from "@/lib/wallet/meter";
import { sweepExpiredLeases } from "@/lib/sales/lease-sweep";
import { observed } from "@/lib/admetos/observability";
import { duePlans, scheduledPlan } from "@/lib/sales/plans/worker";
import { sweepResearch } from "@/lib/sales/research-sweep";
import { purgeResearchResults } from "@/lib/sales/research-execution";
import { drainOutbox } from "@/lib/admetos/outbox";
import { ensureSubscriptions, mappedOrgs } from "@/lib/admetos/subscriptions";

// Per-run cache of each user's outbound webhook URL.
async function getWebhook(cache: Map<string, string | null>, userId: string): Promise<string | null> {
  if (cache.has(userId)) return cache.get(userId)!;
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { taskWebhookUrl: true } });
  const url = u?.taskWebhookUrl ?? null;
  cache.set(userId, url);
  return url;
}

// ── Intent Monitors ───────────────────────────────────────────────────────────
// Runs Exa neural search for each active monitor due to fire, deduplicates by
// domain, and saves new results as entities tagged "intent".

export const runIntentMonitors = inngest.createFunction(
  {
    id: "run-intent-monitors",
    name: "Run intent monitors",
    triggers: [{ cron: "0 * * * *" }], // top of every hour
  },
  async () => {
    if (!isExaConfigured()) return { skipped: "EXA_API_KEY not configured" };

    const now = new Date();
    const monitors = await prisma.intentMonitor.findMany({
      where: { active: true, nextRunAt: { lte: now } },
    });

    let saved = 0;
    const webhookCache = new Map<string, string | null>();
    for (const monitor of monitors) {
      try {
        const slot = await claimSlot("monitor", monitor, now);
        if (!slot) continue;
        const { added, created } = await backgroundWork("radar", () => runIntentMonitorOnce(monitor, slot.key), monitor.userId);
        saved += added;
        await slot.completed();

        // Wake the user's agent if they registered a webhook.
        if (created.length > 0) {
          const url = await getWebhook(webhookCache, monitor.userId);
          await notifyTaskWebhook(url, {
            event: "intent-monitor.completed",
            taskId: monitor.id,
            name: monitor.name,
            query: monitor.query,
            created: created.length,
            items: created,
            completedAt: now.toISOString(),
          });
        }
      } catch (e) {
        console.error("[inngest] intent monitor failed", monitor.id, e instanceof OpError ? e.status : 500);
      }
    }

    return { processed: monitors.length, saved };
  }
);

// ── Research Schedules ────────────────────────────────────────────────────────
// Runs Linkup (or Exa) deep research for each active schedule due to fire.
// If target record specified: merges research into its notes.
// If no target: saves top sources as new entities (deduped by domain).

export const runResearchSchedules = inngest.createFunction(
  {
    id: "run-research-schedules",
    name: "Run research schedules",
    triggers: [{ cron: "30 * * * *" }], // 30 min past every hour
  },
  async () => {
    const now = new Date();
    const schedules = await prisma.researchSchedule.findMany({
      where: { active: true, nextRunAt: { lte: now } },
    });

    let updated = 0;
    const webhookCache = new Map<string, string | null>();
    for (const schedule of schedules) {
      try {
        const created = await runScheduledResearch(schedule, now);
        if (!created) continue;
        updated++;

        if (created.length > 0) {
          const url = await getWebhook(webhookCache, schedule.userId);
          await notifyTaskWebhook(url, {
            event: "research-schedule.completed",
            taskId: schedule.id,
            name: schedule.name,
            query: schedule.query,
            created: created.length,
            items: created,
            completedAt: now.toISOString(),
          });
        }
      } catch (e) {
        console.error("[inngest] research schedule failed", schedule.id, e instanceof OpError ? e.status : 500);
      }
    }

    return { processed: schedules.length, updated };
  }
);

// ── Budgeted Autopilot ────────────────────────────────────────────────────────
// Each due tick is claimed once. Advance the schedule before the first paid
// step and retain spent and held values until a new window actually opens.
export const runAutopilotPlans = inngest.createFunction(
  {
    id: "run-autopilot-plans",
    name: "Run budgeted autopilot plans",
    triggers: [{ cron: "15 * * * *" }], // 15 min past every hour (offset from the other two crons)
  },
  async () => {
    const now = new Date();
    const plans = await prisma.autopilotPlan.findMany({
      where: { status: "active", nextRunAt: { lte: now } },
      include: { allocations: true },
    });

    let processed = 0;
    const webhookCache = new Map<string, string | null>();
    for (const due of plans) {
      try {
        const plan=await claimAutopilotTick(due.userId,due.id,now);
        if(!plan)continue;
        const result=await backgroundWork("autopilot",()=>runAutopilotPlanOnce(plan),plan.userId);
        processed++;

        if (result.ranSteps.length > 0) {
          const url = await getWebhook(webhookCache, plan.userId);
          await notifyTaskWebhook(url, {
            event: "autopilot-plan.completed",
            taskId: plan.id,
            name: plan.name,
            query: `Autopilot ${plan.cadence} run (${plan.status}): ${[...new Set(result.ranSteps)].join(", ")}.`,
            created: result.touched.length,
            items: result.touched,
            completedAt: now.toISOString(),
          });
        }
      }catch(error){
        if(error instanceof OpError&&error.status===403){
          await prisma.autopilotPlan.updateMany({where:{id:due.id,userId:due.userId,status:"active",approvedAt:due.approvedAt},
            data:{status:"paused",pausedReason:"Admin approval ended. Review this plan before continuing."}});
        }
        console.warn("scalar.autopilot_skipped");
      }
    }

    return { processed };
  }
);

// ── Admetos event bus ─────────────────────────────────────────────────────────
// Both inert until the bus is configured (docs/admetos.md).

// Publishes what writes queued in admetos_outbox, in the same transaction as
// the change (Admetos ADR 0060): claims each due row, retries on the
// contract's schedule, keeps what it gives up on as a dead letter. A request
// never waits on the bus; this is the only place Scalar's events leave.
export const drainAdmetosOutbox = inngest.createFunction(
  {
    id: "drain-admetos-outbox",
    name: "Publish Admetos events",
    triggers: [{ cron: "* * * * *" }], // every minute
  },
  async ({step}) => {
    const sent=await step.run("deliver",()=>drainOutbox(prisma));
    await step.run("expire-research",()=>purgeResearchResults());
    await step.run("research-receipts",()=>sweepResearch());
    await step.run("expired-rate-windows",()=>pruneRateWindows());
    await step.run("expired-sales-leases", () => observed("scalar.fleet.sweep", () => sweepExpiredLeases()));
    await step.run("wallet-receipts", () => observed("scalar.wallet.sweep", () => sweepMeters()));
    return sent;
  }
);

// Keeps one subscription per consumed event type for every mapped org, so a
// newly connected workspace starts receiving within a day (or at once, when
// run by hand from the Inngest dashboard).
export const ensureAdmetosSubscriptions = inngest.createFunction(
  {
    id: "ensure-admetos-subscriptions",
    concurrency: { limit: 1 },
    name: "Ensure Admetos subscriptions",
    triggers: [{ cron: "40 3 * * *" }], // daily
  },
  async () => {
    const cfg = consumerConfig();
    if (!cfg) return { skipped: "Admetos bus not configured" };
    const results: Record<string, unknown> = {};
    for (const orgId of await mappedOrgs(prisma, cfg)) {
      results[orgId] = await ensureSubscriptions(prisma, cfg, orgId);
    }
    return results;
  }
);

// Dispatch bounded Treg work independently of the older credit schedules.
// Persist only opaque IDs and aggregate outcomes in the Inngest checkpoint.
export const runTregPlans = inngest.createFunction(
  {
    id: "run-treg-plans",
    name: "Run approved Treg research",
    concurrency: { limit: 6 },
    triggers: [{ cron: "* * * * *" }],
  },
  async ({ step }) => {
    const due = await step.run("due", duePlans);
    const states = await Promise.all(
      due.map((id,i) => step.run("plan-" + i, () => scheduledPlan(id))),
    );
    return {
      checked: states.length,
      finished: states.filter(s => s.state === "finished").length,
      paused: states.filter(s => s.state === "paused").length,
    };
  }
);

export const functions = [
  runTregPlans,
  runIntentMonitors,
  runResearchSchedules,
  runAutopilotPlans,
  drainAdmetosOutbox,
  ensureAdmetosSubscriptions,
];
