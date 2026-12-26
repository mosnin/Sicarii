import Link from "next/link";
import { AutopilotPlanCard } from "@/components/dashboard/autopilot-plan-card";
import { Button } from "@/components/ui/button";
import { getAuthContext } from "@/lib/auth-utils";
import { listAutopilotPlans } from "@/lib/autopilot-operations";

export const dynamic = "force-dynamic";

export default async function AutopilotPage() {
  const { account, workspaceRole } = await getAuthContext();
  const admin = workspaceRole === "admin";
  const plans = await listAutopilotPlans(account.id);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
        <h1 className="text-xl font-semibold">Autopilot</h1>
        <div className="flex gap-2">
          <Button asChild size="sm" variant="outline">
            <Link href="/settings?tab=wallet">Wallet</Link>
          </Button>
          <Button asChild size="sm">
            <Link href="/agent">Ask for a plan</Link>
          </Button>
        </div>
      </div>
      <p className="max-w-2xl text-sm leading-5 text-fg-secondary">
        Admins approve recurring budgets for discovery and enrichment. Anyone in the workspace can pause a
        plan. Each paid step reserves credits first. Outreach steps flag follow-ups for review.
      </p>
      {!plans.length ? (
        <div className="border-y border-border py-5 text-sm">
          <p className="font-medium">No plans yet</p>
          <p className="mt-1 text-fg-secondary">
            Give Scalar a target market, a budget and a schedule to create a proposal.
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {plans.map((p) => (
            <AutopilotPlanCard key={p.id} plan={p} admin={admin} />
          ))}
        </div>
      )}
    </div>
  );
}
