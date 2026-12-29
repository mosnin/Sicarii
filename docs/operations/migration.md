# Preserve sales records through a release

Run the [rehearsal](../../scripts/release/rehearse.mjs) on an isolated machine first. Use two independent restores from one quiescent recovery point for an installation review. Never treat the public repository, a blank installation or a successful test as a copy of the serving database.

## Try it with synthetic data

With Node 22.18 or later, the pinned pnpm dependencies, Docker and loopback port 55488 available, run from the Scalar repository.

```sh
git fetch --no-tags --depth=1 origin 2e2b421746d01d1c4ada6f3beee65a6ee8681e10
pnpm db:rehearse --suite
```

The fetch is needed only in a checkout missing the reviewed main commit. The script verifies the digest of that commit's SQL before use. It creates its own PostgreSQL 17 container with pgvector, ephemeral storage, random local credentials and no mounted customer files. It verifies an instance marker before checking the database. It cannot be pointed at another database. Omit `--suite` for the migration and restore checks alone. The test database disappears with the container. If the host terminates the process abruptly, check for that run's container before starting another.

### What the drill checks

1. Install the [49-table baseline](https://github.com/mosnin/Sicarii/blob/2e2b421746d01d1c4ada6f3beee65a6ee8681e10/prisma/supabase-setup.sql), seed two organizations, dump the database and restore a separate target. The [test data](../../scripts/release/sample.sql) includes same-name buyers, inbox history, credit entries, a sale, an event, a vector and distinct empty, null and text values.
2. Preview the actual Prisma plan, stage the upgrade and compare every original column. Check the original purchase restriction and its replacement together. Verify that the runtime check still reports the legacy restriction.
3. Finish the index change, inspect the runtime role, check the next schema diff and compare original data again. Require the dedicated comparison command to agree. Refuse a second connection to the same database as evidence.
4. Change the amount of a sale, move a contact between owners, change a null and replace an inbox row. Row totals are unchanged. The check must find three altered rows, one reassignment among them, one loss and one addition. Introduce five catalog errors and check each diagnosis.
5. Restore the same backup into a third database and compare it with the original. With `--suite`, build a fresh copy and run database-backed tests. An available `SCALAR_GLOVE_SOURCE` checkout also exercises the producer. Add `--scale` to run four additional high-volume fixtures, each with its own fresh schema.

On 29 December 2026 the drill preserved 4,115 rows across all 49 original tables before, during and after the upgrade. The runtime layout at [a4845a9](https://github.com/mosnin/Sicarii/commit/a4845a9d6a53ead5f8c2a1cdf0ad0183825c015c) had 110 tables, 1,150 columns, 364 indexes, 112 foreign keys and 21 enums. The recovery copy matched the baseline. All 368 selected database tests passed with Glove. This is evidence for that baseline only. The [public deployment comparison](../blueprint/release-comparison.md) explains why the live source still needs separate reconciliation.

## Measure larger workspaces

```sh
pnpm db:rehearse --scale
pnpm db:rehearse --suite --scale
```

Choose the second command to include the database-backed workflow suite in the same run. Leave loopback ports 55488, 55491, 55492, 55495 and 55497 free. The ephemeral data directory can use up to 3.5 GiB of memory. Allow additional space for Docker, PostgreSQL, the test runner and the application. Run on an otherwise idle machine when comparing latency.

| Fixture | What a passing run establishes |
|---|---|
| Workspace | Three consistent reports across 100 inboxes and campaigns. The 100,001st send still counts when attribution is withheld. |
| Campaign | Three reads of 100,000 sends with both confirmed and unresolved replies. Detailed and compact results agree on the measured outcomes. |
| Records | Four query patterns on 100,000 contacts. Exactly one of 32 concurrent changes wins at a shared revision. |
| Mail | 180,000 queue rows across 5,001 workspaces. All 4,000 eligible workspaces receive a turn under each of four partition counts. The callback stops before delivery. |

Read the [scale report](../../scripts/release/scale.mjs) only on exit 0 and after the final `Scale rehearsal` line. Timings are milliseconds. Sizes are UTF-8 JSON bytes. The runner rejects incomplete records, unexpected fields, inconsistent counts and missing partitions. Each fixture connects through the exact test port after the runner verifies the private instance marker. It receives local test settings without the invoking shell's database URLs or provider credentials. No campaign is activated outside the fixture.

Use the [measured examples](../blueprint/scale.md) as a reference. Rehearse with the target infrastructure and representative distributions before setting service objectives.

### Check the runtime connection

The application uses ordered query pipelining in node-postgres 8.23 for concurrent relation reads on one Prisma connection. Statements still execute in order and share the transaction's failure state. The [connection test](../../tests/pg-pipeline.test.ts) sends 64 writes, forces a duplicate key, checks the next statement failed and confirms the same backend can be reused after rollback. This checks a direct PostgreSQL connection. Repeat representative reads and rollbacks through the intended pooler before promotion.

For a pooler that requires the older behavior, set `SCALAR_PG_PIPELINE=0` and restart application instances. Migration, comparison, streaming and notification connections do not inherit this application setting.

## Inspect an installation

Obtain a complete, attributable export of the serving application and its current storage contract. Restore one approved snapshot twice in isolation. Leave the original restore unchanged. Use direct sessions on trusted hosts with separate database identities and no scheduled jobs, webhook delivery, domain purchases, research or mailbox provider access. Disable all writers and take both restores out of rotation.

| Command | Inputs and expected result |
| --- | --- |
| `pnpm db:deploy --stage --dry-run` | Use `POSTGRES_URL_NON_POOLING` for the candidate restore. Review the plan, owners, schema and lock impact. Only reviewed changes belong in this release. |
| `pnpm db:deploy --stage` | Apply the reviewed changes and keep the older two-column rule when present. The schema and row access policy commit together. Concurrent index builds are separate. |
| `pnpm db:compare` | Supply only the two dedicated restore URLs described below. Expect all baseline tables checked, no differences and no undisclosed data in new tables. |
| `pnpm db:verify` | Set `POSTGRES_PRISMA_URL` to the intended runtime role on the candidate restore. An existing pair restriction blocks full readiness until cutover. Review every additional issue. |
| `pnpm db:deploy` | Only after review, verify the replacement key and remove the exact earlier pair restriction if present. A lock timeout or unexpected definition leaves the restriction in place. Run verification and preservation checks again. |

The production CLI uses `POSTGRES_PRISMA_URL` as a fallback for schema work. Confirm both variables explicitly before use. The generated Supabase setup script completes the purchase key change too. It is unsuitable for the two-phase rehearsal. Review every unique constraint, extension, grant and default for the actual host. Do not force a schema push when a diff is refused or a concurrent build leaves an invalid index.

### Compare the two copies

Inject `SCALAR_BASELINE_RESTORE_URL` and `SCALAR_CANDIDATE_RESTORE_URL` through the local process environment. Use direct PostgreSQL connections with explicit database names and `sslmode=verify-full` on remote connections. The CLI ignores application database variables, does not read dotenv files and accepts no command-line URLs. Give it full read access to the restored public tables. Use the same major version and UTF8 encoding. The checks take repeatable-read snapshots and refuse silent row filtering. Snapshot creation is independent, so any concurrent write can invalidate the comparison.

[The comparator](../../scripts/release/preservation.mjs) projects original columns in their original order on both copies. It checks primary key shape and declared data types, then merges sorted digests of the keys and rows in 1,024-row batches. PostgreSQL distinguishes SQL nulls, text and escaped array elements. Digests remain internal. The report uses only counts, expected schema names and bounded issue descriptions. Reassignment counts changes to direct owner columns. A changed link in another table still counts as a row change. This is a full scan and sort. Plan temporary disk space, backup retention and maintenance time accordingly.

- Exit 0 means the compared data matched. Check `db:verify` separately for runtime schema behavior. Validate any intended backfills, new columns, sequences, attachments, out-of-band services and permissions separately.
- Exit 1 means the copies differ or include unsupported layouts. Unmapped new tables, materialized views, partitions, foreign tables, missing primary keys, unlogged tables, an empty user baseline or unexpected new records require review. A legitimate transformation also requires an explicit mapping and a separate reconciliation.
- Exit 2 means the comparison could not complete. Check session policy, timeouts and version compatibility. Never infer a match from partial results.

## Decide when to switch or restore

The prior release identifies a purchase by pipeline and contact. The new key adds `opportunityKey` and assigns `primary` to the first purchase. Keep repeat-purchase writes off until every writer understands that identity. Retain the original grants and recovery point. Pause the previous scheduler, drain work, reconcile uncertain purchases and mail, and use one authoritative writer throughout the change.

If any gate fails, stop the rollout. Preserve logs of committed effects, compare both copies, restore a tested recovery point in isolation and reconcile all changes since that point. Multiple purchases per pair require a mapping before an older application can read them. Never erase a renewal to make an older index fit. Reconcile opt-outs, payments, domain orders, inbox state and provider receipts before resuming any jobs. A database restore cannot reverse those external effects.
