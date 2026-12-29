# Plan a sales project and recover interrupted work

Scalar stores the project, tasks, result history and assignments in Postgres. Use Admetos to control identity, organization access, scopes, approvals, spending and calls to other products. A task can point to an approved receipt. It cannot grant permission to send, buy, bill or read private records.

## Run the first account

1. Open Sales desk, then Projects. Create a project with a stable name. Begin with one or two slots. A slot counts a live assignment across people and agents.
2. Choose Add tasks. Use Account review for one chain per account, a series for sequential steps, or independent tasks for a list. Give each task a short, safe title. Keep private data in the authorized record.
3. Open Capacity. Compare the longest chain with the available slots. Review estimates, holds and overdue work before changing the limit.
4. Use Claim next for the oldest ready task in the selected type. To target a task, open it. Check prerequisites, prior results and the CRM record. Verify name and employer together. Recheck current permissions at the moment of each effect.
5. Record a short result using the receipt or record reference. Complete releases all direct children whose prerequisites are now complete. Hold an uncertain outcome. An administrator checks the provider and the latest sales record before returning held work to the queue.
6. Use the task link to share the decision with another authorized member. Access is checked again. A link alone cannot grant access.

## Require a Treg receipt

Choose **Account review**. Under **Research evidence**, keep **Worker report** for a manual investigation or choose a Treg check. Enter one exact domain per line and set a limit in USD for each call. The total is a ceiling for the entered lookups, before other spending or holds. Queueing does not reserve it.

- **Treg company check** requires one result with the exact domain.
- **Treg people search** requires at least one person with a full name at the domain. Choose a result limit from 1 to 20. A supplied job title must match after normalizing case and whitespace. Suppressed people cannot qualify the result.

A caller needs an eligible lease and separate authority to spend. On an owned task, an administrator selects **Run through Admetos** and confirms the ceiling. A project key cannot pay. A successful lookup records a short result, releases eligible dependents and leaves the actual matches in Research. Follow **Review matches** during the review window. Saving a company or person is a separate decision.

For an agent, send a task like this in `sales_enqueue`. The limit in this example is $0.001. Confirm the current quote and policy before using a particular amount.

```json
{
  "key": "pilot-1",
  "kind": "research",
  "title": "Confirm the company domain",
  "check": { "mode": "company", "domain": "acme.test", "maxCostMicros": 1000 }
}
```

After `sales_claim`, copy the project ID, task ID, revision and `check` into `sales_run_research`. For a people search use `"mode": "people"`, include `limit` and optionally `title`. Check `sales_budget`, review any Admetos approval request and follow its ID. A pending approval is not authority to try another tool. An agent can report a blocker. A text report cannot complete a verified task.

| Interruption | Safe next decision |
| --- | --- |
| Response lost | Read `sales_task`. A repeated call from the same actor and lease recovers the existing outcome or reports the current reservation. |
| Refusal with confirmed release | An administrator can reconcile, record the reason and requeue. The new revision requires its own authorization. |
| Uncertain charge | Keep the task held. Match the receipt to the wallet before resolving the amount in Research. A manual amount alone cannot prove a result. |
| Grant withdrawn after dispatch | The paid receipt stays with the workspace. Only an administrator can apply a current matching receipt to the held task. No new charge is required. |
| Suppression, no match or expired evidence | Keep dependent work stopped. Reassess the target before planning a different task. A retry cannot buy the same result on that task. |

The database locks the project and rechecks authority before reserving funds. It releases those locks before contacting the provider. On return it checks the task, lease, organization, operation, charge and sealed evidence again. A unique task and lease revision prevents two callers from reserving the same run. See [research billing](research.md) for reconciliation and retention.

## Agent protocol

Through the Admetos gateway, find the installed Scalar tools and describe only the ones you need. Gateway names begin with `scalar_`. The native names below also work in the local [fleet skill](../../plugins/scalar/skills/scalar-fleet/SKILL.md).

| Operation | Input and next action |
|---|---|
| `sales_project` | Use a stable request key and 1 to 64 slots. A replay must match the original configuration, even after an administrator changes capacity. |
| `sales_enqueue` | Supply 1 to 100 tasks, each with a unique key, title and kind. Optional `dependsOn` holds up to 16 keys in this project, from the same batch or a prior batch. Supply estimated seconds from 1 to 86,400 and offset-aware deadlines when known. Cycles, changed keys and unresolved parents reject the batch. |
| `sales_work` | Fetch 30 at a time. Repeat the same filters with `next` as `cursor`. ID order keeps a task's position across state changes. With `order=action` ready tasks come first, then holds, leases, waiting and completed work. A live change can move a task between pages. Restart on filter changes and use a fresh scan for new arrivals. |
| `sales_plan` | Compare slot scenarios and inspect the first 12 tasks on one longest remaining path. Up to 10,000 open tasks and 160,000 open prerequisite links per plan. Split a larger project into phases before reaching this limit. |
| `sales_claim` | Use a fresh `requestKey` per pull and reuse it if that response is lost. Request 1 to 20 tasks, optionally by kind. Request `checks: "only"` for Treg work or `checks: "skip"` for worker reports. Project-only keys and non-admin human operators automatically skip verified checks. For a particular `taskId` request one. A replay returns only unchanged, live assignments from the first result. Treat stale or empty results as a stop signal. |
| `sales_task` | Read all direct parents with results, the first 12 children and the latest 20 receipts. Continue history with `before`. Do not pass private text into another product without authorization. |
| `sales_run_research` | For a lease with a check, copy its projectId, taskId, revision and check. Run only under a separate spending grant. This operation records the verified outcome. |
| `sales_renew` | Supply task ID, project ID and current revision during the final five minutes. A lease begins at 15 minutes, extends by up to 15 minutes and lasts at most one hour from the original assignment. Use the returned revision. A paused project accepts reports and blocks claims and renewals. |
| `sales_report` | Return 1 to 20 results for one project with the current owner, task ID, revision, state (`done` or `held`) and a short result. Use `sales_finish` for one. One conflict rejects all changes. Retry identical arguments, including the result. |

An example research and verification batch follows. Replace `projectId` with the authorized project ID and use new stable keys for each campaign.

```json
{
  "projectId": "010c048d-353e-4554-ace5-b335fd63c34f",
  "tasks": [
    { "key": "a:employer", "title": "Confirm employer", "kind": "research", "estimateSeconds": 120 },
    { "key": "a:rules", "title": "Check restrictions", "kind": "qualify", "estimateSeconds": 60 },
    { "key": "a:review", "title": "Review evidence", "kind": "review", "dependsOn": ["a:employer", "a:rules"], "estimateSeconds": 60 }
  ]
}
```

At one slot the model takes 240 seconds. At two slots the first two tasks may run together and review finishes after 180 seconds. More capacity cannot shorten the 180-second prerequisite chain. A hold on either parent blocks review even if a slot is free.

## Read the model correctly

With estimates on every open task, the units are seconds. With any missing, the model assigns every task one step. It assumes full durations for work already in progress, immediately available people or agents, interchangeable slots and resolved holds. It excludes review queues outside the project, network delays, rate limits, provider quotas and retries.

The minimum for a given capacity is the larger of the longest prerequisite chain and the total effort divided by the slot count, rounded up. The schedule simulates a priority queue ordered by longest remaining chain. It releases all simultaneous completions before starting more work. Matching the lower bound proves optimality under these assumptions. A gap measures room for improvement, not a promised saving. The dispatch queue itself honors intake order among ready tasks. A deadline flagged as impossible misses even with unlimited slots in this model. A deadline without that flag can still slip.

## Recover safely

| Observation | Recovery |
|---|---|
| 401 or 403 | Stop and refresh Admetos membership, organization, grant and installation state. Discard cached private context when access ends. |
| 409 or a stale dispatch | Re-read `sales_work` for `owner=me` and the specific task. Reconcile any effects before trying a new action. |
| 429 or no slots | Back off with jitter. Do not create extra identities or projects to bypass an administrative limit. |
| Expired assignment | The read view shows a hold. A later claim can persist it. An administrator checks external receipts before releasing it. |
| Lost provider response | Keep the result on hold. Search the provider by its receipt or idempotency key. A new lease is never proof that the earlier call failed. |
| Lost realtime feed | Refresh the project. Polling remains available. Recheck the workspace marker before writes. |

## Optional work graph

Use a dedicated Aura database with a least-privilege runtime identity. Store the URI, database, username and password as server-side secrets only. Rotate any temporary credentials before onboarding a workspace. Enforce uniqueness on `key` for `ScalarGraphFence`, `ScalarProject` and `ScalarTask` before concurrent ingestion. Keep foreign relationships out of these labels.

The projection contains pseudonymous identifiers, generation, revision, task state and the relationships `HAS_SALES_TASK` and `REQUIRES`. It omits names, task titles, contact details, results, evidence and credentials. Active issuer-bound workspaces participate when configured unless an administrator opts out. Review this default and the retention policy before configuring a shared installation.

Settings, Agent, Project graph shows the last acknowledged sync and pending revisions. A failed write leaves receipts for retry. Disabling sharing queues remote cleanup. Wait for cleanup to finish before retiring the integration or deleting its credentials. A small workspace marker prevents older retries from recreating removed nodes. When sharing resumes after cleanup, Scalar can project the current task revisions again. Never derive current permission or ownership from a graph copy.

## Reproduce the concurrency simulation

With PostgreSQL 17 and pgvector available locally, set SCALAR_PG_BIN to the PostgreSQL binary directory. Run as an unprivileged user with no application secrets. Arguments select accounts per project, concurrent projects and independent application processes.

    node scripts/benchmarks/project-load.mjs 500 3 4

The harness creates a disposable socket-only database, uses the deployed SQL layout and issues paired claims and reports from different processes. It checks unique owners, prerequisite completion, the 64-slot ceiling, revision continuity and final state. Its throughput covers the local database and task library. It excludes public HTTP, Accounts, the MCP gateway, vendor response time and delivery. Measure those separately before setting fleet size.

### Observed local run, 26 December 2026

The 2,500-account run used one project and four application processes. All 10,000 tasks completed in 119.181 seconds including setup of the project, enqueue, planning, claims and reports. The workers repeated 1,280 pulls and 628 reports. The run reached 64 active tasks and finished without a duplicate assignment, premature start or missing revision. The 95th percentile was 469 ms for claims and 647 ms for reports under contention. Timing includes concurrent work on the test machine and excludes external services. Repeat under the intended infrastructure before estimating a service level.

The [MCP limits](../../src/lib/mcp/tools/sales.ts) matter even if the database is idle. At 120 pulls and 120 batch reports per minute per workspace, perfect batches of 20 yield a ceiling of 2,400 tasks per minute across that path. One task per pull cuts this to 120. Empty polls, partial batches and retries consume calls too. A second ceiling is the sum of available slots divided by the mean time a task occupies one. For 64 slots and a minute of effort per task the service ceiling is 64 tasks per minute. Use the smallest applicable ceiling after including prerequisites, instantaneous volume limits, user review, gateway policy, spend and provider quotas.

## Interactive limits

Scalar counts dashboard submissions per person and workspace. Up to 90 submissions enter validation in a minute. Project actions, inbox requests and research proposals share 40 per person. Pausing plans has a separate allowance of 10 per person. Admin actions, including paid lookups and policy changes, keep a shared 40 per workspace. A member's refused admin action leaves this allowance intact. Use the server's Retry-After value on a 429 and reuse the original request key. Charging, approvals and project slots still need their own checks.
