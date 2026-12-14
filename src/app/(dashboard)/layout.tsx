import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { AgentIsland } from "@/components/dashboard/agent-island";
import { NoticeStack, type Notice } from "@/components/dashboard/notice-stack";
import { planFor } from "@/lib/credits";
import { PostSignInPreloader } from "@/components/preloader/PostSignInPreloader";
import { PRELOADER_FLAG } from "@/components/preloader/flag";
import { cookies } from "next/headers";
import { getAuthContextOrNull } from "@/lib/auth-utils";
import { isAdmetosEnabled } from "@/lib/admetos/config";
import { workspaceDisplayName } from "@/lib/workspace";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const ctx = await getAuthContextOrNull();
  const user = ctx?.account ?? null;
  const admetos =
    ctx && isAdmetosEnabled() ? { workspaceName: workspaceDisplayName(ctx.account) } : null;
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
  if (user && user.creditsRemaining < planFor(user.plan).credits / 10) {
    notices.push({
      id: `credits-low:${user.plan}`,
      text: `Credits running low: ${user.creditsRemaining.toLocaleString("en-US")} left`,
      action: { label: "Top up", href: "/settings" },
    });
  }
  if (exhaustedPlans > 0) {
    notices.push({
      id: `autopilot-budget:${exhaustedPlans}`,
      text: "Autopilot stopped: a plan reached its budget",
      action: { label: "Review", href: "/autopilot" },
    });
  }

  // Once per sign-in (the flag is set where sign-in completes, see flag.ts).
  const playPreloader = (await cookies()).get(PRELOADER_FLAG)?.value === "1";

  return (
    <DashboardShell
      isStaff={isStaff}
      admetos={admetos}
      status={
        user && (
          <AgentIsland
            credits={user.creditsRemaining}
            plan={user.plan}
            radarActive={radarActive}
          />
        )
      }
    >
      {children}
      <NoticeStack notices={notices} />
      <PostSignInPreloader
        play={playPreloader}
        logoSrc="/logo-icon-light.png"
        admetosMarkSrc="/admetos-mark-96.png"
        productName="Scalar"
        colors={["var(--primary)", "var(--chart-1)", "var(--primary-ink)"]}
      />
    </DashboardShell>
  );
}
