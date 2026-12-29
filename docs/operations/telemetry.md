# Trace Scalar across Admetos

Operators need to answer three different questions. Is the public surface responsive? Did a request reach Accounts, Research, the event bus or a sales tool? Did the resulting action commit? Use the availability monitor for the first, sampled traces for the second and workspace receipts for the third.

## Data boundaries

Scalar follows [Admetos ADR 0029](https://github.com/mosnin/Admetos/blob/7b600ce579038d2934da151039b18c8d3190d6a5/platform/docs/adr/0029-observable-traces.md). It propagates W3C trace context. A valid parent keeps its sampling decision. A root uses `OTEL_TRACES_SAMPLER_ARG` from 0 to 1. A low initial value such as 0.05 limits routine volume. A diagnostic environment can use 1.

The [exporter](../../src/lib/admetos/trace-export.ts) accepts a complete HTTPS `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` or appends `/v1/traces` to `OTEL_EXPORTER_OTLP_ENDPOINT`. Standard collectors may use server-side `OTEL_EXPORTER_OTLP_HEADERS`. Without a destination the app propagates context without queuing spans.

- [Known operations](../../src/lib/admetos/span-wire.ts) include MCP requests and individual tools, sales reads and mutations, agent projects, login, service calls, inbound events, publications and scheduled work. The registry bounds label cardinality.
- Spans contain a trace and span ID, optional parent ID, timing, kind, service, operation, success or failure, optional HTTP status and a short failure class. They exclude workspace and contact identifiers, URLs, names, email addresses, prompts, tool arguments, raw responses, provider error text and credentials.
- Next.js schedules a flush after responding. A process can hold 2,048 spans. A flush sends batches of up to 128, within a five-second budget. Overflow drops the oldest records. A failed batch is counted and discarded. Check `scalar.trace_dropped` and `scalar.trace_export_unavailable` warnings. In-memory totals reset on process exit.
- The receiver rejects an entire malformed batch before writing. Validated points still depend on Analytics Engine delivery and sampling. A successful HTTP response does not prove a durable sale, message or charge.

## Receiver deployment

The [dedicated Worker](../../workers/telemetry/index.ts) accepts the Scalar subset of OTLP/HTTP JSON. Admetos diagnostic jobs have their own collector and admission protocol. Keep those routes unchanged.

1. In the owning Cloudflare account, configure a Workers Analytics Engine binding `TRACES` with dataset `admetos_scalar_traces`. Use the [Worker configuration](../../workers/telemetry/wrangler.jsonc) and set `VERCEL_TEAM_SLUG`, `VERCEL_TEAM_ID`, `VERCEL_PROJECT_NAME` and `VERCEL_PROJECT_ID` to the exact designated producer. Set `STAGE` to `preview` or `live`. Use distinct receivers and audience URLs for concurrent environments.
2. Verify [Vercel's OIDC issuer](https://vercel.com/docs/oidc/reference) for the team. This build authorizes only the production alias of the configured project. The isolated preview has its own project ID and production alias. Other branches, local builds, development tokens and personal sessions cannot publish.
3. Pin the owned receiver origin as `AUDIENCE` in the shared wire contract. The app accepts only the exact `INGEST` URL for workload identity. Set `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` to that URL on the matching Vercel project. Leave the header variable unset. The official SDK obtains a short-lived token for the receiver. Neither user credentials nor a standing Cloudflare token are required.
4. Check the receiver's `GET /health` for 204 and verify that a request without identity to `POST /v1/traces` returns 401. A 503 indicates missing bindings or an ingestion failure. A 400 signals the packet failed validation. A 413 exceeds the byte cap. A 415 indicates an unsupported content type or encoding.
5. Send one ordinary request to Scalar's health endpoint on the chosen release. Find `scalar.health` with its correct stage in Analytics Engine. Separately inspect the application's readiness flags. Every application rollout that adds a traced operation must release the updated receiver allowlist first.
6. To stop export, remove the endpoint variables and redeploy the application. To stop acceptance immediately, disable the receiver route. Keep transaction receipts and any pending delivery reconciliations intact.

## Operator queries

Only authorized operators should query this dataset. The index combines stage and operation. Blobs 1 to 7 hold stage, operation, outcome, failure class, trace ID, span ID and parent span ID. Doubles 1 to 4 hold elapsed milliseconds, HTTP status or zero, span kind and original end time in epoch milliseconds. The built-in timestamp is ingestion time.

```sql
SELECT blob2 AS operation, blob3 AS outcome, blob4 AS reason,
       SUM(_sample_interval) AS sampled_spans,
       SUM(_sample_interval * double1) / SUM(_sample_interval) AS mean_ms
FROM admetos_scalar_traces
WHERE blob1 = 'preview' AND timestamp > NOW() - INTERVAL '1' HOUR
GROUP BY operation, outcome, reason
ORDER BY sampled_spans DESC
LIMIT 50
```

The weighting accounts for Analytics Engine sampling. App sampling may also be active. Missing observations mean unknown coverage. A trace can be incomplete due to sampling, process termination, clock skew or queue pressure. Never derive invoices, outbound volume or completion counts from spans.

For an incident, filter on the trace ID from the Admetos activity record. Link child spans by the parent ID within that trace. Check the relevant workspace for authoritative evidence before intervening.

| Symptom | Check | Response |
| --- | --- | --- |
| No new traces | Endpoint, sampler, receiver health, project binding, last ingestion | Run a controlled readiness check and compare warnings before raising sampling |
| Repeated 401 or 403 | Current membership, install, token audience and actor | Ask the workspace owner to correct access. Preserve the original request |
| Research timeout | Wallet and operation receipt | Hold the charge. Follow [research recovery](research.md) |
| Send interrupted | Provider state and Outbox | Pause, reconcile, never resend from a trace alone |
| A task is stalled | Current revision, lease, prerequisites, project state | Use [project recovery](projects.md) and preserve evidence |
| Unusual failure volume | Stage, operation, failure class, deployment time | Stop the affected operation, compare the previous release and verify recovery with a controlled request |

## Mail worker counters

The scheduled jobs export five bounded, aggregate values on completed mail runs. In Analytics Engine, doubles 5 through 9 hold checked, completed, flagged, errors and interrupted. A reporting failure cannot replay a job. A thrown job may have a failure span without counters. Missing spans and pre-upgrade points have unknown coverage. Never reconstruct customer records or charge a workspace from traces.

| Operation suffix on `scalar.outreach.` | Checked | Completed | Flagged |
| --- | --- | --- | --- |
| `replies` | Retry attempts | Handled replies | None |
| `inbox` | Mailbox checks | Successful reads | None |
| `drafting` | Enrollment attempts | Drafts written or sequences completed | Stops and unusable contacts |
| `policy` | Decisions | Approved | Held |
| `drain` | Recorded dispatch outcomes | Confirmed sends | Failed, held or uncertain |
| `recovery` | Stale claims moved | Returned for fresh checks | Provider outcome uncertain |
| `history` | Sales record attempts | Applied or already complete | Still unresolved |

With multiple active delivery lanes, each completed lane records a separate `drain` span. Sum checked, completed and flagged across steps. A span count cannot tell you how many clock runs completed. A replay can emit more than one observation. Use the Inngest result for planned width (`lanes`), participating steps (`active`), exhausted steps (`exhausted`) and workspaces offered an extra turn (`resumed`). Compare with queue ages and reconcile by the original Outbox record before acting. The counters carry no recipient, mailbox or lane membership.

Errors count caught work or retrieval failures. Interrupted is one when the start budget expired. Neither value represents the number of lost messages. Check the workspace queue ages, then the [incident response](delivery.md#check-queue-health). A sampled run with no errors cannot establish queue freshness.

```sql
SELECT blob2 AS job,
       SUM(_sample_interval * double5) AS checked,
       SUM(_sample_interval * double6) AS completed,
       SUM(_sample_interval * double7) AS flagged,
       SUM(_sample_interval * double8) AS failures,
       SUM(_sample_interval * double9) AS interrupted
FROM admetos_scalar_traces
WHERE blob1 = 'preview' AND blob2 LIKE 'scalar.outreach.%'
  AND timestamp > NOW() - INTERVAL '1' HOUR
GROUP BY job
ORDER BY interrupted DESC
```

## Reproduce the checks

Run `pnpm exec vitest run tests/trace-export.test.ts tests/telemetry-receiver.test.ts`. Set `SCALAR_MEASURE_TRACES=1` and pass `--silent=false --reporter verbose` for a local 256,000-span stress test. It includes signature verification and parsing with in-memory writes. For real app and gateway traffic use the [isolated rehearsal](../../scripts/admetos-lab/README.md), which validates exported batches against the Worker parser.

## Workspace operations

Open Sales desk, Operations. Agents with workspace read access can use `sales_operations`. Request `hours` of 1, 6 or 24. The default is 6. Start without `detail` to save context. Set it to true only for the first eight affected tools and first six open projects. The human view includes project names. The agent response returns IDs and counts. A key limited to one project uses `sales_work` and `sales_plan` instead.

The report reads a single repeatable Postgres snapshot and takes the database time. Counts use the signed-in workspace. Event counts use the active Admetos organization. A missing connection is different from a connected org with no queued events. No agent prompt, customer data, error text or wallet value enters this report.

- **Now** includes work awaiting a decision, held and overdue tasks, active leases, provider issues, send settings, graph opt-in, mailbox setup, research and event delivery. Pause and approval are separate decisions. An active inbox may have read failures. A task can be both held and overdue. Do not add the rows to estimate unique items.
- **Activity** counts finished tasks and recorded tool calls in the selected rolling window. The report excludes its own reads and assistant admissions. An interrupted process or failed log write can leave a gap. Check for `scalar.agent_log_unavailable` and confirm effects from transaction receipts.
- A call is refused when the tool admission check declines it. An approved execution may subsequently fail. A tool result that records a hold, a rejected draft or no matches can still be successful. Earlier allowed records with no final disposition are unknown. An anonymous request stopped before an actor is established appears only in request-level monitoring.
- Success is successes divided by successes plus execution failures. The display uses the two-sided 95% Wilson score interval with the normal quantile 1.959964. This interval assumes independent observations with one underlying rate. Retries and batches often violate that assumption. Treat the bounds as descriptive. Never use them as automatic authority to send or spend.
- Durations include policy checks and callback execution, ending before log insertion. Median, P95 and P99 use discrete ranks over recorded execution times. A zero-millisecond result is valid. No measurement means unknown latency. The timing excludes network transit to Scalar and waits in other products.
- An unresolved research item is uncertain, reserved for at least two minutes or running for at least a day. An event delayed over five minutes needs a drain check. Only the service operator can redrive dropped events. An unconfirmed send must be reconciled with the provider before another attempt.
- Open Settings, Agent for recent entries. The source, outcome and duration remain next to the tool. Admins can expand Trace and copy an ID for the collector query. The ID correlates observations and conveys no authority. An unsampled ID may have no collector rows.

The browser refreshes visible operations every 30 seconds and combines project and research notifications over five seconds. Hidden tabs close the stream. Refresh after changing an external dependency.

### Controlled evidence on 26 December 2026

The isolated candidate serving `d7137e8` sent a health probe and an anonymous tool-list request. The Vercel workload used a short-lived audience-bound identity. The Cloudflare dataset showed `scalar.health` with status ok and `scalar.mcp.request` with reason denied. The application returned HTTP 401 for the latter. This verifies transport from the preview. Neither probe exercised real customer accounts or production traffic.

### Operations load check

In a disposable local Postgres fixture with the current schema, run `SCALAR_LOCAL_FIXTURE=1 SCALAR_MEASURE_OPERATIONS=1 pnpm exec vitest run tests/sales-operations.test.ts --silent=false --reporter verbose`. Use the isolated database setup described in [the agent project guide](projects.md). Never run load fixtures against a customer workspace.

The 26 December check inserted 200,000 observations across 50 operations. It checked 180,000 successful executions, 10,000 failures and 10,000 refusals. With no project detail to transmit, the compact JSON measured 704 bytes. Removing the second aggregation from that path reduced the median of eight warm reads from 409 ms to 222 ms on this shared development host. The same version took a median 371 ms to return the detailed report (1,434 bytes). These measurements include database access and response construction in the test process. They exclude network transit, customer traffic and live platform latency.
