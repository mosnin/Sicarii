# Public service checks

The existing Cloudflare trigger runs at minutes 7, 22, 37 and 52 UTC. Keep the Worker off workers.dev and do not add an HTTP trigger. It checks the same six fixed public paths on the customer site and the isolated preview. It sends no user credentials, follows no redirects and discards all response bodies. A health report can be readable while the installation is incomplete. A valid MCP challenge is a refusal with the correct discovery link.

Apply [schema.sql](schema.sql) to the designated service history D1 database, then bind `SERVICE_SAMPLES` to this Worker and the [receiver](../telemetry/index.ts). The producer writes one row per stage and scheduled slot. Duplicate runs keep the first result. Late invocations leave a gap. Each stage prunes samples older than 14 days on its next successful write. A stopped monitor cannot prune, so purge the table as part of a permanent retirement.

A full day has 96 slots per stage, 192 new rows and 1,152 public requests across both stages. At steady state each new row replaces one expired row. No operation writes a row per Scalar user, mail, trace or tool call. The primary key orders one stage by time. A receiver read returns at most 192 rows for its own stage. It verifies the Vercel project, environment, audience and owner before consulting D1. The preview project's identity has no way to ask for live history.

## Verify a rollout

1. Match the two deployment IDs, schedules, route settings and database name against the intended environment. Keep the prior Worker versions for rollback.
2. Run `SCALAR_MEASURE_TRACES=1 pnpm exec vitest run tests/service-checks.test.ts tests/telemetry-receiver.test.ts`. Upload only bundles built from the reviewed commit. Preserve all existing receiver settings and Analytics Engine bindings.
3. Verify the receiver's health check and refusal of anonymous trace uploads and service reads. Verify that the monitor has no public URL. Recheck the schedule after deployment.
4. After a scheduled slot plus two minutes, check the database for one row per stage. Do not insert a synthetic row to fill a missing interval. Compare status codes and timings with a second network. A discrepancy can be regional. Investigate the origin, route, request limits and current release before declaring downtime.
5. To roll back, restore the previous Worker versions with their prior bindings. Retain the history for incident review. Stop interpreting old readings as current.

These checks measure public response contracts at sampled times. They cannot confirm a signed-in sale, continuous uptime, message delivery, approval, or a successful account installation. For those outcomes see [the installation guide](../../docs/operations/connections.md).
