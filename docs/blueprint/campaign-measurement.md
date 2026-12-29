# Campaign measurement checks

27 December 2026. These are synthetic, local measurements. They are useful for regression checks and give no delivery promise or production latency guarantee.

## Evidence before optimization

Review [the counting rules](../operations/outcomes.md) before looking at a rate. The daily calendar and the campaign report have different clocks. Compare both against independently constructed fixtures. Keep test traffic separate from real mailboxes.

| Check | Construction | Observed |
| --- | --- | --- |
| Numerical oracle | [Python exact rational arithmetic](../../scripts/outcomes-oracle.py) and [production TypeScript](../../tests/outcomes-distribution.test.ts) | 3,920 cases, identical discrete quantiles. Largest absolute error in mixture log, predictive mean or tail probability below 1e-11. |
| Repeated looks | Sum the surviving probability of every possible count at each look and remove first boundary crossings | Total probability conserved. The chance of ever excluding the fixed true rate remained below 5% on the tested independent streams. |
| Mail history | [Paginated provider histories](../../tests/outcomes-mail-window.test.ts) and cursor changes, large decimal message identifiers, expired cursors and failed storage | The next read continues from durable progress. Invalid or ambiguous history cannot certify a complete read. |
| Human and agent | [Bound campaign](../../scripts/admetos-lab/outcomes.mjs) with 60 first sends in a paused inbox | 56 mature, four pending, eight observed replies, three unresolved. Same counts through Admetos MCP and the browser. One new reply raised the count to nine on the live page. |
| Resource limit | [PostgreSQL 17 workload](../../tests/outcomes-volume.test.ts), one campaign, mixed reply quality and 100,000 initial sends | Compact 2,588 ms and 2,906 ms, 920 bytes. Detailed 3,115 ms, 1,551 bytes. A selection of 100,001 fails explicitly. |
| CRM contention | [100,000 records](../../tests/records-scale.test.ts), 24 reads per shape, then 32 writers using one revision | Median stable read 11.9 ms. Filtered p95 39 ms. One applied revision, 31 conflicts. |

The first mixed-message implementation took about 1.8 to 2 seconds at only 10,000 sends. Splitting direct and unmatched evidence into separate branches before aggregating took 199 to 255 ms for that fixture. Check the actual query plan before adapting indexes. Compare the same send population, horizon and unresolved count. Do not divide response time by rows and use that as a per-row service guarantee.

## Reproduce

Use a fresh, private database with the current schema for each volume test. The scripts check a loopback address, explicit test flag and database name. Apply the generated SQL with the required extensions. Keep provider keys, real data and delivery services out of this run.

- Set `SCALAR_OUTCOME_ORACLE=1` and run `pnpm exec vitest run tests/outcomes-distribution.test.ts`. Python 3 uses the standard library.
- Run `tests/outcomes-postgres.test.ts` on the disposable Scalar PostgreSQL fixture. It checks access, ambiguous joins, expired read windows and wallet identity.
- Use `SCALAR_LOCAL_FIXTURE=1` and `POSTGRES_PRISMA_URL=postgresql://scalar@127.0.0.1:55491/scalar_test` for the isolated campaign test. Set `SCALAR_OUTCOME_VOLUME=100000`, `SCALAR_OUTCOME_MIXED=1` and optionally `SCALAR_OUTCOME_PLAN=1`. Run `tests/outcomes-volume.test.ts` separately. It deliberately creates a large temporary population.
- Use port 55497 for the separate CRM workload with `SCALAR_MEASURE_RECORDS=1`. Restore an empty database between runs.
- Follow the [signed lab](../../scripts/admetos-lab/README.md) to reproduce discovery, the live update, the weekly CSV, phone controls and the scenario calculator.

A positive result here does not validate live provider clocks, headers, user intent, representativeness, a randomized experiment or commercial lift. Compare a controlled pilot to actual provider receipts before relying on the integration.
