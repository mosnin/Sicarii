import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { AgentIsland } from "@/components/dashboard/agent-island";
import { NoticeStack, type Notice } from "@/components/dashboard/notice-stack";
import {displayBalance} from "@/lib/wallet/status";
import { planFor } from "@/lib/credits";
import { redirect } from "next/navigation";
import { getAuthContextOrNull } from "@/lib/auth-utils";
import { isAdmetosEnabled } from "@/lib/admetos/config";
import {workspaceMarker} from "@/lib/admetos/scope";
import { workspaceDisplayName } from "@/lib/workspace";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const ctx = await getAuthContextOrNull();
  if (!ctx) redirect("/sign-in");
  const user = ctx.account;
  const funds=displayBalance(user.id);
  const admetos =
    ctx && isAdmetosEnabled() ? { workspaceName: workspaceDisplayName(ctx.account),role:ctx.workspaceRole==="admin"?"Admin":"Member",marker:workspaceMarker(ctx.account.id,ctx.actor.id) } : null;
  const isStaff = user?.role === "admin" || user?.role === "team";

  // Live radar count for the AgentIsland HUD; non-critical chrome, never fail
  // the layout over it.
  let radarActive = 0;
  let exhaustedPlans = 0;
  if (user) {
    try {
      radarActive = await prisma.intentMonitor.count({
        where: { userId: user.id, active: true },
      });
    } catch {
      /* island simply shows 0 */
    }
    try {
      exhaustedPlans = await prisma.autopilotPlan.count({
        where: { userId: user.id, status: "exhausted" },
      });
    } catch {
      /* no budget notice */
    }
  }

  // Notices that need a person: an autopilot plan stopped at its budget, and
  // credits under a tenth of the plan's allowance.
  const notices: Notice[] = [];
  const billing=await funds;
  if(billing && billing.creditsRemaining < (billing.wallet==="local"?planFor(user.plan).credits/10:1)){
    notices.push({
      id: `credits-low:${user.id}:${user.plan}`,
      text: `Credits running low: ${billing.creditsRemaining.toLocaleString("en-US")} left`,
      action: { label: "Wallet", href: "/settings?tab=wallet" },
    });
  }
  if (exhaustedPlans > 0) {
    notices.push({
      id: `autopilot-budget:${exhaustedPlans}`,
      text: "Autopilot stopped: a plan reached its budget",
      action: { label: "Review", href: "/autopilot" },
    });
  }

  return (
    <DashboardShell
      isStaff={isStaff}
      admetos={admetos}
      status={
        user && (
          <AgentIsland
            key={user.id+":"+(billing?.creditsRemaining??"unavailable")}
            credits={billing?.creditsRemaining??null}
            plan={user.plan}
            radarActive={radarActive}
          />
        )
      }
    >
      {children}
      <NoticeStack notices={notices} />
    </DashboardShell>
  );
}
