import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { AgentIsland } from "@/components/dashboard/agent-island";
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
  if (user) {
    try {
      radarActive = await prisma.intentMonitor.count({
        where: { userId: user.id, active: true },
      });
    } catch {
      /* island simply shows 0 */
    }
  }

  return (
    <DashboardShell isStaff={isStaff} admetos={admetos}>
      {user && (
        <AgentIsland
          credits={user.creditsRemaining}
          plan={user.plan}
          radarActive={radarActive}
        />
      )}
      {children}
    </DashboardShell>
  );
}
