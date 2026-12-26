import { AutopilotPlanCard } from "@/components/dashboard/autopilot-plan-card";
import { getAuthContext } from "@/lib/auth-utils";
import { listAutopilotPlans } from "@/lib/autopilot-operations";
import { ResearchPlans } from "./research-plans";
import ui from "./plans.module.css";

export const dynamic = "force-dynamic";

export default async function AutopilotPage() {
  const { account, workspaceRole } = await getAuthContext();
  const plans = await listAutopilotPlans(account.id);
  return (
    <div className={ui.page}>
      <ResearchPlans stream={!!process.env.SCALAR_LIVE_POSTGRES_URL} />
      <section className={ui.credit} aria-labelledby="credit-title">
        <header>
          <h2 id="credit-title">Credit plans</h2>
          <span>{plans.length}</span>
        </header>
        {plans.length ? (
          <div className="space-y-2">
            <p>These plans use CRM credits. Outreach steps flag follow-ups for review.</p>
            {plans.map((p) => (
              <AutopilotPlanCard key={p.id} plan={p} admin={workspaceRole === "admin"} />
            ))}
          </div>
        ) : (
          <p>
            No credit plans. Ask Scalar for a credit plan to run the original discovery and follow-up
            workflow.
          </p>
        )}
      </section>
    </div>
  );
}
