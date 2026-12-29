# Scalar sales platform map

28 December 2026 | Implementation candidate | [Operator guides](https://docs.admetos.si/scalar)

A seller names a market, verifies an account, earns a response and records the buyer's next commitment. A team of agents can share the work. A reviewer must be able to trace each decision to a source and reverse the commercial interpretation when the evidence changes.

Scalar owns the sales record, including external relationships, pipeline, suppression, outreach decisions and revenue corrections. Admetos controls identity, organization grants, spend, shared context, service discovery, cross-product orchestration and trace context. Installing another product should add a capability without moving ownership of the customer record.

**Release status.** This map describes the candidate. The public site and the latest code have different histories. A registered manifest, a running job and a completed customer transaction each need separate evidence. See [journeys and interruption handling](journeys.md) for the intended experience. Some states in those diagrams are design targets.

## Where the work happens

```mermaid
flowchart TD
  H[Seller or operator] --> A[Admetos sign-in and workspace]
  A --> D[Sales desk, CRM, campaigns and settings]
  E[External agent] --> M[Admetos gateway or Scalar MCP]
  I[Internal assistant] --> O[Scoped sales operations]
  M --> O
  D --> O
  O --> W[(Postgres records, leases and receipts)]
  O --> WB[Versioned research workbooks]
  WB -->|existing records and evidence| W
  WB -->|reviewed lookup plan| WP[Leased project checks]
  WP -->|recheck authority and limits| R
  WB -->|review diff| U{Admin confirms current inputs}
  U -->|atomic change and history| W
  O --> AP[Research proposals]
  AP --> AG{Human grant, expiry, budget}
  AG -->|eligible| S[Bounded Treg schedule]
  S --> R[Admetos Research]
  S -->|review tasks| W
  O --> R
  R --> AB[Admetos Billing]
  O --> SM[Scalar reservations and settlement]
  SM --> AB
  SM --> W
  A --> AC[Admetos grants and context]
  AC --> O
  AC --> M
  R --> T[Treg companies, people and work email]
  W --> J[Scheduled send and inbox sync]
  J --> G{Current authority, suppression, hours and capacity}
  G -->|eligible| P[Mailbox provider]
  G -->|unknown or denied| B[Hold or review]
  P -->|messages and replies| W
  W --> IX[Inbox checkpoints and read windows]
  IX --> CY[Campaign outcome evidence]
  CY --> MS[Weekly reports and eligible scenarios]
  MS --> D
  W --> U[Admetos event outbox]
  U --> EB[Admetos Events]
  EB --> C[Installed consumers]
  EB -->|Verified inbound activity| W
  W --> N[Optional Neo4j work projection]
  W --> L[Workspace refresh]
  L --> D
  O --> X[Sampled OTLP traces]
```

## Capability by decision

| Decision | Human path | Agent or service path | Evidence and limits |
|---|---|---|---|
| Who can act? | Sign in, switch workspace, Settings, Agent | Admetos bearer, Scalar OAuth or scoped key | [Auth](../admetos.md). Validate a real organization switch, role downgrade, uninstall, key rotation and sign-out before launch. |
| What is the objective? | Sales desk, Projects | sales_project, sales_enqueue, sales_work | [Project guide](../operations/projects.md). Acyclic prerequisites, state counts, slot comparisons and a critical path via sales_plan. See the [paired scheduling study](queue-experiment.md). Operators pause or resize projects. |
| Who owns the next step? | Claim next, Report, Requeue | sales_task, sales_claim, sales_renew, sales_finish, sales_report | A claim is an expiring lease. A worker supplies the revision and a concise result. Expired leases appear under review immediately. The next claim persists the hold. Reconcile side effects before release. |
| Which claim has evidence? | Projects, Account review, Research evidence | sales_run_research | [Verified tasks](../operations/projects.md#require-a-treg-receipt). A named task, fixed target and ceiling, one lease, a matching provider receipt and current eligible evidence control completion. The reviewer can inspect matches separately. |
| Is this organization connected? | Settings > Connections > Workspace checks | Environment profiles and an administrator check of Events | [Configuration and receipts](../operations/connections.md). Local key counts, active subscriptions, queues and recent receipts answer different questions. |
| How much is available? | Settings > Wallet | get_balance and get_usage | [Shared wallet](../operations/shared-wallet.md). Scalar reserves the approved maximum, captures successful units and tracks uncertain settlements. Existing local workspaces need explicit migration. |
| What can we spend? | Research, Edit limits, Request history | sales_budget and Admetos approval | [Research policy](../operations/research.md). Shared daily cap, agent share, per-request ceiling and unreconciled holds. Admetos owns the wallet. |
| Which companies match? | Research, Find companies, Check a company | sales_accounts | Review a search by industry, country, technology or domain. Only a separate exact-domain result can create a new company. [Company checks](../../src/lib/sales/research-company.ts) |
| What does the email evidence mean? | Research, Find work email, Verify an address | sales_email | Require the full name and matching work domain. Delivery checks never authorize outreach. [Work address rules](../../src/lib/sales/work-email.ts) |
| How can research continue unattended? | Autopilot, Research plans, review project | sales_propose_research_plan, sales_research_plans, sales_pause_research_plan | [Schedules](../operations/schedules.md). An admin confirms the exact target, count and maximum in USD. The worker creates review tasks. |
| Which people match? | Sales desk, Research | sales_prospects | [Treg](../../src/lib/sales/treg.ts) through Admetos Research. Exact employer domain and full name on enrichment. Display only matching work email. Review the receipt and identity before a separate CRM write. |
| Which account facts changed? | CRM > Views, fields, history, CSV review | sales_fields, sales_records, sales_field_history, sales_set_fields, sales_views, sales_save_view, sales_remove_view | [Typed records](../operations/records.md) pin definitions, cells and saved views. [Table behavior and timing](record-table.md) cover sparse values, keyboard control and exact numeric order. |
| What should be researched or updated? | CRM > Workbooks | sales_workbooks, sales_evaluate_workbook, sales_workbook_plan, sales_queue_workbook, sales_capture_workbook, sales_workbook_runs, sales_save_workbook | [Workbook contract](../operations/workbooks.md). Reuse matching receipts, price the gaps, queue bounded tasks, review calculated values and keep CRM writes human controlled. |
| Which facts are reliable? | CRM, Knowledge, Offer and product | sales_sources, get_provenance, sales_knowledge, sales_check_claims | [Review statements](../operations/sales-development.md#review-one-fact) against a versioned brief. Only current approved quotations can support a seller claim. Re-review older drafts when facts change. |
| Which target should we work next? | AI SDR, Autopilot | sales_sdr, sales_sdr_capacity, sales_propose_sdr | [Compare senders](../operations/sales-development.md#share-sender-capacity), then submit a bounded Treg proposal. An administrator reviews the linked setup and lifetime ceiling. Delivery remains separate. |
| Which mailbox can act? | Domains, Inboxes, Sending | sales_request_mailbox, sales_mailboxes, sales_provision_mailbox | [Mailbox workflow](../operations/mailboxes.md). Human purchase and DNS approval, single-use creation, receipt recovery and activation. AgentMail handles verified replies within limits. |
| What should a message say? | Campaigns, Outbox | lint_email, review_email, queue_email | [Playbooks](../../src/lib/outreach/playbooks.ts) and [writer](../../src/lib/outreach/writer.ts). Use verifiable relevance, accurate identity and a single low-pressure question. No invented familiarity. |
| Which statements have a source? | Campaigns > Draft review, Outbox, Knowledge | sales_review_copy | [Check a draft](../operations/campaigns.md) against the current campaign revision and approved statements. Unresolved claims block delivery. |
| Which version did we approve? | Outbox, [Review and reconcile](../operations/delivery.md) | sales_outbox, get_outbound_email | [Delivery design](dispatch.md). Tie actor, mailbox and copy to a revision. Hold disputed sends. Repair recorded history without another provider call. |
| What is waiting too long? | Sales desk > Operations > Mail queues | sales_operations with detail, sales_outbox | [Worker rotation and recovery](mail-rotation.md) and [delivery capacity](delivery-capacity.md). Separate time due from time since a check. Confirm delivery before resolving an incident. |
| May it leave now? | Review, opt-outs, pause, time windows, volume and warmup | compliance_check, sending_status, never_email_list, pause_sending | [Gate](../../src/lib/outreach/gate.ts) and [sender](../../src/lib/outreach/sender.ts). SENDING claims a check. A separate reservation takes capacity before provider I/O. MAYBE_SENT needs reconciliation. |
| What happened? | Conversations, Calendar, Numbers, CRM | list_needs_you, add_suppression, record_meeting, numbers_summary | Classify replies, stop on objection, record commitments and correct the outcome. Keep booked, attended, won and collected amounts distinct. |
| How did the workspace change? | Numbers, [Workspace](../operations/analytics.md) | sales_analytics | Compare equal elapsed periods, inspect completed work and settled cost, and bound direct replies across messages including follow-ups. |
| Which campaign results have full evidence? | Numbers, [Campaign outcomes](../operations/outcomes.md) | sales_campaign_outcomes | [Check](campaign-measurement.md) exact direct replies, interest and opt-outs. Distinguish pending from unknown. Run a scenario only with a comparable eligible audience. |
| Is it healthy? | Sales desk, [Operations](../operations/telemetry.md#workspace-operations) and Settings, Agent | sales_operations, Cloudflare checks, outbox, sampled spans and projection receipts | Verify collector receipt and downstream processing separately. Availability alone says nothing about a tenant's successful workflow. |

## Admetos integration

The [portfolio map](portfolio.md) lists who owns each decision, the producer and consumer code at reviewed revisions, overlapping sales stores and the checks required for a live connection.

The [installation manifest](../../public/.well-known/admetos-app.json) is authoritative for the candidate. It lists 182 tools, 12 published event types, eleven subscription filters and five object kinds. The [agent catalog](../../plugins/scalar/catalog.json) offers 19 skills. Contacts map to people, companies to organizations, deals to work, conversations to threads and enrichment assertions to claims. A production installation must refresh its grants and discovery cache after a manifest change.

| Product or service | Implemented boundary | What must still be proven |
|---|---|---|
| Accounts, Govern, MCP | PKCE login, org binding, membership events, revocation, scoped tool effects and agent attribution | Run through the real gateway as a reader, writer and revoked agent. Validate access immediately after switching tenants. |
| Billing | A signed lab imported 200 Scalar credits once, held two web searches, settled one for $0.02 and released the miss. The final balance was 2,177,700 microdollars after 2,300 microdollars of research. Verify the Billing deployment, installation grants, import approvals, funding and scheduled recovery before admitting real spend. |
| Research, wallet, Treg | Six synchronous read routes cover company and buyer research, work address discovery and mailbox checks. Each call has its own ceiling up to 250,000 micro-USD. Existing enrichment providers remain for prior workflows. | Capture a real quote, hold, charge and result. Refuse unsupported or ambiguous identity. Reconcile unknown charges before retry. |
| TellMe | Signed response intake, deduplication, consent and attribution | Replay an accepted submission and its withdrawal. Confirm suppression and one resulting attribution. |
| Podium | [Advisory evaluator](../../src/lib/commercial/podium.ts) binds a commercial review to a turn, revision, grant and account. | Confirm a real authorized resolver and delivery path. A call ending grants no authority to email. |
| Marketer, reporting and other consumers | Signed opportunity and deal events, including won, lost, corrected and reopened | Replay under the same deal identity with a newer revision. Require the consumer to replace the previous amount and acknowledge the correction. |
| Glove | [CRM handoff](../../src/lib/admetos/glove.ts). A verified person with explicit company evidence can link to a demo. Newer revisions supersede older activity. | Refresh the subscription, confirm the two-way link and replay a cancellation before a late reschedule. Keep demo activity separate from marketing permission. |
| Poggle | The [comparison host](https://github.com/mosnin/markdown/blob/codex/scalar-company-comparisons/workers/platform/shared/product-reads.ts) groups checks by record. Scalar's explicit `get_entity` summary returns only ID, status and update time. | Install the summary schema and conditional reads together. Verify the target workspace before requesting any record. An old schema must stop comparison. |
| Operate, Stored and shared context | Optional destinations for related work and explicitly permitted context | Demonstrate consent, stable links, revocation and deletion before treating a handoff as connected. |
| Neo4j Aura | [Projection](../../src/lib/sales/graph.ts) contains hashed workspace, project and task identifiers plus prerequisite links, revision, generation and state. Postgres owns all decisions. | Enable only with retention and deletion rules, uniqueness constraints, backlog monitoring and a rebuild procedure. There is no general graph query tool for agents. |

## Fleet contract

1. Discover tool names from the active installation. Load only the skill needed for [work](../../plugins/scalar/skills/scalar-fleet/SKILL.md), [research](../../plugins/scalar/skills/scalar-prospect/SKILL.md) or [outreach](../../plugins/scalar/skills/scalar-outbound/SKILL.md). The local MCP route is /api/mcp/mcp.
2. Use a stable project key and one durable source key per task. Batch up to 100 rows. A project admits 1 to 64 active slots. Claim up to 20 tasks for 15 minutes. Choose fewer when provider latency is high. One process queues up to 128 mutations per workspace and project before returning 429. Use jittered backoff. Postgres still checks shared capacity across processes.
3. Read only the required CRM record, recent conversation, permission status and approved facts. A claim assigns responsibility. Separate grants control costs, product writes and external effects.
4. Record a short result and the current revision. Keep ambiguous charges, uncertain email and conflicting identities on hold. Resuming work must start from receipts, never a blind retry.
5. Watch the state counts. The project feed sends an invalidation to the matching workspace. The browser refetches authorized data. A missing dedicated connection leaves polling available. Browser sound is opt-in.

Individual operators can begin with one slot and manual approval. For a team, separate review from research and use a small spending ceiling. For a fleet, limit simultaneous work by mailbox headroom, budget and observed provider latency. A project slot limit is not a measured throughput guarantee. The queue coordinates workers. External agents or the built-in assistant still need to perform the assigned work.

For a workbook calculation, [the agent skill](../../plugins/scalar/skills/scalar-workbooks/SKILL.md) describes a sparse read, a receipt pin, a priced task plan and an audit-only capture. An agent must not equate allocation with a wallet debit. The [workspace design reference](../design/design.md) maps these decisions to the surfaces used by a reviewer.

## Operator evidence and economics

The [scheduling study](sourcing-study.md) tests how a fixed research budget can produce more verified accounts under tight limits. The [release comparison](release-comparison.md) separates the serving application from what the branches can reproduce.

The [handoff study](agent-study.md) compares eight synthetic workflows. It explains the difference between a correct refusal and a successful resolution, the assumed cost of review and why production evidence is still needed.

- Record each source receipt, accepted identity, draft version, approval actor, provider ID, response class, opt-out and corrected deal ID. Some correlations still need a production receipt. Use the smallest retention period that satisfies the workspace's policy.
- Compare cohorts by sender, audience, strategy version and time period. Use unique people and allow time for replies. Calculate qualified replies divided by delivered prospects, attended meetings divided by booked meetings, and total attributable costs divided by verified wins. Leave a metric unknown when the denominator is unavailable.
- Keep safety metrics beside commercial outcomes. Watch bounce and complaint rates, late opt-outs, ambiguous deliveries, stale leases, queued event age, failed projections and wallet discrepancies. Pause affected senders before raising volume. Do not manufacture warmup traffic.
- Reuse Admetos Research and the existing scheduler. Batch work, cache eligible facts within their lifetime and sample trace spans. The [Cloudflare monitor](../../workers/availability/index.mjs) checks only four fixed public contracts every 15 minutes. It has no customer payload. Send alerts to an approved destination after validating ownership and retention.
- The [trace exporter](../../src/lib/admetos/observability.ts) uses operation names, W3C trace identifiers, duration and status. Keep raw email, names, tool arguments and secrets out of spans. Confirm end-to-end trace correlation and delivery reliability before relying on dashboards.

## Release gates

1. **Reconcile the live deployment.** Identify its source or recover a complete deployment export. Compare saved views, typed CRM fields, campaign rules, research, mailbox history, workspace switching and legacy URLs. A redirect alone does not prove parity.
2. **Rehearse persistence.** Run [the storage drill](../operations/migration.md) with the [high-volume checks](scale.md) and check the old and new purchase keys. Restore a recent backup in isolation. Compare columns, unique indexes, tenant policies, counts and foreign keys. Use a reviewed forward migration and test rollback. Keep legacy mailboxes and mail messages separate from scalar_outreach_mailboxes and scalar_outreach_messages. Never run the bootstrap script unreviewed against an existing database.
3. **Configure staging.** Use the [configuration checks](../operations/connections.md). Run `pnpm run doctor --profile=platform`. Supply a dedicated Admetos client and registered callback, database, job signing, shared rate limiter, encryption, provider and event credentials. Configure research and tracing. Review the optional graph, stream and registrar variables in [.env.local.example](../../.env.local.example). Presence checks alone do not verify access.
4. **Run a contained pilot.** Use an isolated workspace, synthetic contacts and a controlled inbox. Keep automatic approval off. Demonstrate approval, refusal, one delivery, bounce, unsubscribe, reply, a corrected sale and consumer acknowledgment. Confirm the collector sees the same trace. Exercise stop and replay while another worker is active.
5. **Promote gradually.** Keep the previous deployment and database recovery point available. Start with one organization and low volume. On duplicate effects, wrong identity, unaccounted spend, lost revocation or data drift, pause jobs, disable sending, roll traffic back and reconcile external receipts before resuming. Never restore blindly over newer writes.

## Signed sales journey

The [isolated lab](../../scripts/admetos-lab/README.md) exercises Accounts, the gateway, Research, Billing, the event bus and an optional Marketer database. A synthetic seller approves a match, a signed agent claims work, and a replayed form creates one sales record. A correction and a reopening change the outcome. Reversed, repeated deliveries leave Marketer with the latest revision. Revocation holds unfinished tasks and stops new calls. The test provider returns a fixture. The ledger is local. A production installation still needs its own client, grants, funded wallet, collector and provider receipts.

## Reproduce the checks

Use an empty disposable Postgres database with the reviewed candidate schema. The fixture suite writes synthetic accounts and deletes them afterward. Keep SCALAR_LOCAL_FIXTURE unset on any shared deployment.

```sh
pnpm exec tsc --noEmit
pnpm lint:ds
pnpm lint:arch
pnpm exec vitest run --maxWorkers=2 --testTimeout=45000
SCALAR_LOCAL_FIXTURE=1 SCALAR_LIVE_POSTGRES_URL="$POSTGRES_PRISMA_URL" pnpm exec vitest run tests/sales-fleet.test.ts
pnpm exec next build --webpack
```

## Release baselines

The 23:37 UTC inventory on 28 December covers [103 Scalar branches](scalar-branches.md), [87 Admetos branches](admetos-branches.md) and [133 docs branches](docs-branches.md). Files at a branch tip include inherited work. Check the handler, active configuration, receipt and consumer before treating a feature as live.

- Scalar's [default branch](https://github.com/mosnin/Sicarii/commit/6c47a0d14c43fdd227986a72a20a706cddc351ae) diverged before the [main sign-in changes](https://github.com/mosnin/Sicarii/commit/2e2b421746d01d1c4ada6f3beee65a6ee8681e10). Its unique commit removes the Apps launcher and Home introduction. [Sales review 121](https://github.com/mosnin/Sicarii/pull/121) targets main, preserves existing features and includes the newer Admetos path. Promote a reviewed SHA explicitly.
- Admetos' [default baseline](https://github.com/mosnin/Admetos/commit/7b600ce) and [launch baseline](https://github.com/mosnin/Admetos/commit/4f5607e) have two and fourteen unique commits respectively. Verify the MCP and Accounts changes on the same release tree before using a live grant.
- The [original Scalar guide](https://github.com/mosnin/zeroindex-theme/pull/57) and [Sales desk update](https://github.com/mosnin/zeroindex-theme/pull/136) shipped on the docs main branch. The docs service deploys independently of the app. Use the published definitions to inspect the candidate and the installed manifest to determine which calls a workspace can use.
