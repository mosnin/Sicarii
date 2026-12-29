import { redirect } from "next/navigation";
import { getDbUser } from "@/lib/server-user";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import { DashboardOverview } from "@/components/dashboard/dashboard-overview";
import { DashboardPreloader } from "@/components/dashboard/dashboard-preloader";
import { hasCompletedFirstRun } from "@/lib/welcome-orchestrator";
import { computePulse } from "@/lib/pulse";
import { listPendingDrafts } from "@/lib/breakup-operations";
import { HomeOutreachCard } from "@/components/outreach/home-outreach-card";
import type { PendingDraftItem } from "@/components/dashboard/breakup-queue";

// New radar signals over the last 7 days. Kept out of the component body so the
// time window (Date.now) isn't an impure call during render.
async function recentRadarSignals(userId: string): Promise<number> {
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const agg = await prisma.monitorRun.aggregate({
    _sum: { found: true },
    where: { userId, createdAt: { gte: since } },
  });
  return agg._sum.found ?? 0;
}

// The everyday "Needs you" counts. Kept out of the component body so the time
// window (Date.now) isn't an impure call during render.
async function countNeedsAttention(
  userId: string,
): Promise<{ replied: number; dueFollowup: number; toEnrich: number }> {
  const followupCutoff = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
  const [replied, dueFollowup, toEnrich] = await Promise.all([
    prisma.contact.count({ where: { userId, status: "REPLIED" } }),
    prisma.contact.count({
      where: {
        userId,
        status: "CONTACTED",
        OR: [{ lastContactedAt: null }, { lastContactedAt: { lt: followupCutoff } }],
      },
    }),
    prisma.entity.count({ where: { userId, status: "NEW" } }),
  ]);
  return { replied, dueFollowup, toEnrich };
}

export default async function DashboardPage() {
  const user = await getDbUser();
  // Behind auth.protect, but be explicit: a null user means no session - send to
  // sign-in rather than rendering a dashboard of zeros.
  if (!user) redirect("/sign-in");

  // New users with no ICP and no data land on /welcome for the first-run
  // performance. Check is fast (two small queries) and skipped if not needed.
  // Workspaces skip it: the first-run performance is a human moment, and the
  // team CRM fills through sharing and agents, not an ICP interview.
  const done = user.accountType === "workspace" || (await hasCompletedFirstRun(user.id));
  if (!done) {
    redirect("/welcome");
  }

  const [totalContacts, totalCompanies, enriched, inConversation, radarActive] = user
    ? await Promise.all([
        prisma.contact.count({ where: { userId: user.id } }),
        prisma.entity.count({ where: { userId: user.id } }),
        prisma.contact.count({
          where: {
            userId: user.id,
            enrichment: { not: Prisma.AnyNull },
          },
        }),
        prisma.contact.count({
          where: {
            userId: user.id,
            status: { in: ["CONTACTED", "REPLIED", "QUALIFIED"] },
          },
        }),
        prisma.intentMonitor.count({ where: { userId: user.id, active: true } }),
      ])
    : [0, 0, 0, 0, 0];

  // The living-state number on the dashboard's Radar line.
  const radarSignals = user ? await recentRadarSignals(user.id) : 0;

  // "Needs you": the everyday worklist. Cheap counts that answer "what should I
  // do now" the moment a returning user lands - replies waiting, follow-ups due,
  // companies still missing a full profile.
  const { replied, dueFollowup, toEnrich } = await countNeedsAttention(user.id);

  // Breakup drafts: stalled deals Scalar has already drafted a close-out for,
  // awaiting one-click human review. Best-effort, like the Pulse - never let a
  // review-queue read 500 the dashboard. Dates are serialized to ISO strings
  // for the client component boundary.
  let breakupDrafts: PendingDraftItem[] = [];
  try {
    const pending = await listPendingDrafts(user.id, { limit: 10 });
    breakupDrafts = pending.map((d) => ({
      id: d.id,
      subject: d.subject,
      body: d.body,
      createdAt: d.createdAt.toISOString(),
      contact: d.contact,
    }));
  } catch (e) {
    console.warn("[dashboard] breakup drafts read failed", e);
  }

  // The Pulse: what the agent did since the last dashboard visit. Compute the
  // delta from the PREVIOUS lastSeenAt, then stamp it forward. Skipped on the
  // very first visit (lastSeenAt null) so nobody gets their whole history
  // bragged back at them; computePulse returns null when the window is empty.
  let pulse = null;
  try {
    if (user.lastSeenAt) {
      pulse = await computePulse(user.id, user.lastSeenAt);
    }
    await prisma.user.update({
      where: { id: user.id },
      data: { lastSeenAt: new Date() },
    });
  } catch (e) {
    // The Pulse is non-critical chrome; never let it 500 the dashboard.
    console.warn("[dashboard] pulse/lastSeenAt update failed", e);
  }

  return (
    <>
      <DashboardPreloader name={user?.firstName ?? ""} />
      <DashboardOverview
        firstName={user?.firstName}
        totalContacts={totalContacts}
        totalCompanies={totalCompanies}
        enriched={enriched}
        inConversation={inConversation}
        radarActive={radarActive}
        radarSignals={radarSignals}
        pulse={pulse}
        isEmpty={totalContacts === 0 && totalCompanies === 0}
        needs={{ replied, dueFollowup, toEnrich, radarSignals }}
        breakupDrafts={breakupDrafts}
        outreach={<HomeOutreachCard userId={user.id} />}
      />
    </>
  );
}
