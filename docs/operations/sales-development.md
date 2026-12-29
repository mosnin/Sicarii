# Sales knowledge and development

Use **Knowledge** to review the wording a team can use about its own offer. Use **AI SDR** to prepare a research plan and estimate which inboxes could handle the work. Keep **Autopilot**, the [research budget](research.md) and the [delivery queue](delivery.md) open for the separate decisions that follow.

## Review one fact

1. Confirm the organization in the workspace switcher. As an administrator, open Knowledge and record what you sell, who buys it, the problems to explore, writing style, next step and exclusions. Save the brief. Older product notes are still available. Both the notes and the brief are unverified guidance.
2. Under Evidence, read the original public HTTPS source yourself. Check that it applies to this product and market. Approve one complete statement for 1 to 365 days. Avoid private URLs, credentials, personal information and customer names without permission. Scalar records your review and the expiration. It does not fetch or validate the page.
3. Use **Check wording** to compare a draft with that statement. Changing a quantity, qualifier or attribution breaks the match. An exact match establishes wording against current approval. It cannot establish the underlying fact or the suitability of the message for a particular recipient.
4. Withdraw an outdated statement immediately. Review affected drafts, queued messages and proposals. A withdrawal removes support for future work. It cannot recall messages or automatically repair copies of a claim in existing text.

Saving guidance, approving a statement or withdrawing approval advances the knowledge revision. History shows the change and whether you made it. Resolve concurrent edits by reading the current revision before saving again. Writers receive complete approved quotations within a fixed context budget. They can receive fewer than five. Never assume the selected quotes are the entire library.

## Plan a bounded search

An administrator can keep several setups in the same Admetos workspace.

1. In AI SDR, choose **New setup**. Select an exact company domain or an industry with an optional country code. Set 1 to 10 accounts and 0 to 5 people per account. Leave people at zero for a company-only search. Optional enrichment requires identity checks including employer. Skip doubtful matches.
2. Set the daily discovery limit high enough for one run. Three companies and two people at each require nine records. Choose one run, 2 to 30 daily runs or 2 to 13 weekly runs. Inspect the maximum number of calls and the ceiling per run and over the lifetime of the plan. One US dollar equals 1,000,000 micro-USD. The ceiling is an upper bound. Check current Admetos policy and wallet availability separately.
3. On **Senders**, model up to 32 inboxes, a target, working days, a time zone and hours. On **Evidence**, choose up to five reviewed statements. You can save incomplete draft setups. An open plan locks the linked setup until completion or closure.
4. Review the checks and save. A complete target within the discovery limit and a current knowledge revision can be proposed for research even when there is no sending capacity. Press **Submit research for review**. The resulting record includes a snapshot of the checks. This action consumes no research credit.
5. Open the plan in Autopilot. A human administrator reviews the target, lookups, maximum spend, schedule and current evidence. A changed setup, expired proof or replaced sender can block approval. Close that plan, review the current setup and propose again. Pause active research separately if the brief changes after approval.
6. Follow the [scheduled research procedure](schedules.md) for project tasks, receipts and recovery. Review and approve CRM and outbound actions separately. Archiving a setup preserves history.

## Share sender capacity

Select the setups competing for the same senders and compare them together. The API accepts 1 to 64 distinct setup IDs with their current revisions. The estimate uses the workspace day, prior attempts that consume capacity, mailbox warmup limits, eligible inboxes and the shared daily cap. Paused delivery, pending replies or a missing footer can reduce it to zero. An inbox restricted to a campaign or to requested replies cannot supply first contacts here.

Each assignment consumes an integer unit from an eligible inbox and the workspace. The [allocator](../../src/lib/sales/shared-capacity.ts) first helps the setup with the smallest filled proportion, breaking ties by the larger next gain and then stable ID. It can move an existing assignment to another eligible inbox to keep scarce options available. Compare the total gap with the overlap lost by sharing. Check the timestamp and repeat after any change. This estimate reserves nothing. It does not schedule exact send times, infer consent or authorize contact.

The [exhaustive test](../../tests/shared-capacity.test.ts) compares total allocation and sorted fill proportions with enumeration across 13,824 small cases. The larger fixture shares 24,000 slots among 64 setups requesting 32,000 in total. These are synthetic limits, unrelated to provider throughput or a safe outreach rate.

## Connect a supervised agent

Use the [sales development skill](../../plugins/scalar/skills/scalar-sales-development/SKILL.md) with Admetos MCP. Start with a short page of `sales_sdr`, then select one ID. Use `sales_sdr_capacity` for a shared estimate, `sales_knowledge` for the selected evidence and `sales_check_claims` for up to 20 comparisons. Pass expected revisions. The supervised host adapter supports these reads only when the host also approves the scope.

A permitted agent can call `sales_propose_sdr` with the saved ID, revision and a fresh UUID key. After a lost response retry the identical arguments and key. Do not mint a new key to escape a conflict. A proposal cannot approve itself. Agents have no tool here for approving seller claims, changing the setup, buying a domain or sending email.

The browser uses the current signed workspace marker on every read and write. Its routes are `/api/knowledge`, `/api/knowledge/verify-claims`, `/api/ai-sdr` and `/api/ai-sdr/simulate`. Keep browser credentials and markers out of agent prompts. For a workspace mismatch, stop and reconnect to the intended organization. For a timeout after a write, verify the current receipt before attempting another change.
