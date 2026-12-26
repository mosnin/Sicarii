# Trace Scalar across Admetos

Operators need to answer three different questions. Is the public surface responsive? Did a request reach Accounts, Research, the event bus or a sales tool? Did the resulting action commit? Use the availability monitor for the first, sampled traces for the second and workspace receipts for the third.

## Data boundaries

Scalar follows [Admetos ADR 0029](https://github.com/mosnin/Admetos/blob/codex/admetos-pwilms/platform/docs/adr/0029-observable-traces.md). It propagates W3C trace context. A valid parent keeps its sampling decision. A root uses `OTEL_TRACES_SAMPLER_ARG` from 0 to 1. A low initial value such as 0.05 limits routine volume. A diagnostic environment can use 1.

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

## Reproduce the checks

Run `pnpm exec vitest run tests/trace-export.test.ts tests/telemetry-receiver.test.ts`. Set `SCALAR_MEASURE_TRACES=1` and pass `--silent=false --reporter verbose` for a local 256,000-span stress test. It includes signature verification and parsing with in-memory writes. For real app and gateway traffic use the [isolated rehearsal](../../scripts/admetos-lab/README.md), which validates exported batches against the Worker parser.
