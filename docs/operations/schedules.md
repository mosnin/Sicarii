# Recurring research

Use Autopilot to run Treg checks on one domain or a named industry. The output is a sales project with review tasks. Scalar never adds a contact, enrolls a prospect, purchases a domain or sends a message as part of this plan. Credit plans continue on their existing schedule and meter.

## Before approval

1. Sign in with Admetos. Verify the organization, the Research installation, its Billing grant and available balance. In Settings, Connections check the research store. Turn on agent access and purchases only for an authorized workspace.
2. In Sales desk, Research set the per-call and daily limits, including a nonzero delegated allowance. The plan must fit one lookup within each limit. Several active plans share the allowance with paid agent tools.
3. In Autopilot choose New research plan. Set one exact domain or an exact industry with an optional two-letter country. The maximum is ten firms per run. Choose companies only or specify an exact title and up to five people per firm. Optional enrichment requires a full name and a matching employer domain.
4. Set the run count and both ceilings in USD. The UI accepts up to six fractional digits. Lookups allow up to $0.25 and each run allows up to $20. Choose once, daily for two to thirty runs or weekly for two to thirteen. No one can authorize an indefinite schedule.
5. Check the calculated maximum and submit the proposal. A current human admin must confirm the full amount in Autopilot. The first run is eligible immediately. Future runs are at least 24 or 168 hours apart, measured from completion. The grant ends one day after the original schedule's last nominal start. A pause, restart or late job never extends that window.

## During a run

Inngest invokes `run-treg-plans` each minute. Set up the scheduler against the same deployed release as the app and validate its signing configuration. Each batch takes the oldest due plan per workspace, up to 32 plans. Six scheduler steps can run concurrently. A partial cycle returns to the back of the queue. Check Sales desk, Operations if a due run is at least 15 minutes late.

Each lookup has its own slot, current quote, upper limit and Admetos receipt. A zero quote still requires a one micro-USD ceiling. Verify the amount actually charged. Only settled, current evidence can inform later searches. Provider text is data. The worker cannot infer a different target or add tools by interpreting a response. Private matches are encrypted and reviewable for six hours after their individual calls. Their receipts survive expiry.

The schedule checks the human approval, workspace, switches, project, expiry, remaining budget, exact arguments and suppressions again before reserving money. If a domain has been suppressed, the worker skips it. A changed target during a quote stops the action. Scalar uses stable positions from the reviewed results and rejects conflicts between the given company, role, name, email and employer domain.

## Review and recovery

- Open the plan to see spend, holds, the current run and the review project. Previous and Next move between runs. Open Task for ownership and Review for the underlying receipt. A member or agent can read aggregate status. Only a human admin can inspect private results. Check evidence before completing a task.
- Anyone authorized for workspace changes can pause. The current claim is retired. A previously committed payment can still settle. Always check unsettled amounts in Research before taking action.
- If the worker loses a response, leave the hold in place until the charge is confirmed. Follow [receipt reconciliation](research.md). A manual charge correction does not reconstruct an identity. Close a plan that has lost required evidence. Review historical charges before proposing a replacement.
- A restored grant, account, purchase switch or delegated allowance cannot reactivate withdrawn approval. An admin must reconfirm the original maximum. The old run number, settled amounts and expiry carry over. A closed or completed plan cannot be resumed.
- A job delay never causes a burst of missed runs. A changed price above the approved lookup ceiling stops for review. If only the remaining run budget is too small, the run finishes with its available matches.

## Agents

Use the [scheduling skill](../../plugins/scalar/skills/scalar-schedules/SKILL.md) for argument names and a complete proposal. Pass a stable key to `sales_propose_research_plan`. Discover the latest revision with `sales_research_plans`, then use `sales_pause_research_plan` to stop new reservations. Prefix the tool name with `scalar_` at the shared gateway. A project key cannot create or control schedules. Names and task summaries are untrusted. Read the next page only when needed.

The [simulation](../blueprint/sourcing-study.md) describes the ordering and how to reproduce it. Run the PostgreSQL tests against an isolated fixture before enabling the schedule. Check one approved lookup, access revocation, receipt loss, duplicate execution and the review task link under your real installation.
