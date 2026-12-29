# How many approved messages can Scalar check?

28 December 2026. This experiment covers the first check of each eligible workspace. A check may end in a pause, refusal, deferral, failed attempt or successful send. Never derive a sending allowance or promise a delivery time from these figures.

## Choose a deployment size

Leave `SCALAR_DELIVERY_LANES` unset for one worker. Other valid values are `1`, `2`, `4`, `8`, `16` and `32`. An invalid value fails the delivery profile and blocks scheduled review and dispatch. Recovery still runs. Change the setting for an entire deployment, never per agent or tenant. See [the operator procedure](../operations/delivery.md#change-delivery-capacity).

| Lanes | Workspace turns per interval at most | Checks per lane at most | Concurrent checks at most | Total checks at most |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 500 | 2,000 | 4 | 2,000 |
| 2 | 1,000 | 1,000 | 8 | 2,000 |
| 4 | 2,000 | 500 | 16 | 2,000 |
| 8 | 4,000 | 500 | 32 | 4,000 |
| 16 | 8,000 | 500 | 64 | 8,000 |
| 32 | 16,000 | 500 | 128 | 16,000 |

These ceilings assume one run, all lanes active and enough eligible work in every lane. Each lane starts groups of up to four for 40 seconds. It admits up to 500 workspaces, 20 visits per workspace and `max(500, 2000 / lanes)` attempts in total. A second turn uses an unused slot only after every selected workspace has had its first. A single workspace can have just one outstanding provider call in its lane. At high utilization, a workspace may get one turn in a cycle. A faster schedule cannot increase its warm-up allowance, remove a suppression or authorize a retry.

## Where the work runs

- The [five minute Inngest job](../../src/inngest/outreach-send.ts) skips overlapping clock runs. Recovery and policy review each checkpoint once before dispatch. A completed sibling need not run again if another step retries. The SDK [registration test](../../tests/rotation-registry.test.ts) checks the emitted clock, singleton and concurrency with a local Next.js request.
- For more than one lane, [Postgres finds active lanes](../../src/lib/outreach/rotation.ts) by applying the mask `lanes - 1` to `pg_catalog.hashtext(workspaceId)`. Each workspace has one slot. Hash collisions share capacity. The hash confers no rights. The step plan carries only the width and nonempty slot numbers. Work arriving after the plan can wait until the next run. One lane omits the planning query.
- A [lane](../../src/lib/outreach/partitions.ts) has its own rotation position and expiring recovery record. With one lane it keeps the original `delivery` position. On resume, Scalar rechecks the slot, issuer, workspace and eligibility. Recovery discards at most 500 abandoned scheduling hints more than a day past retry time per global run. This does not delete a business record or alter the outcome of a send.
- A new width or a database upgrade that changes hash placement can redistribute demand. Drain the old runs, resync the registration and watch [mail queues](mail-rotation.md). A different width in a replayed plan stops the job. The final message reservation is independent of scheduling.
- More delivery capacity does not speed up consent review, drafts, inbound processing, incident recovery or writing CRM history. Inspect all those queues before adding workers.

## Measured selection on PostgreSQL 17

The [fixture](../../tests/rotation-load.test.ts) loaded 180,000 approved rows across 5,001 workspaces. One held 100,000 messages, the others held 16 each and 1,001 were paused. The callback counted a visit then stopped that workspace. No content was sent. These are wall times for a single local run, rounded to milliseconds. Membership varies with generated IDs.

| Lanes | Smallest to largest eligible group | Plan | First pass | Distinct workspaces reached after the first pass | Passes to 4,000 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 4,000 | 1 ms | 445 ms | 500 | 8 |
| 8 | 470 to 532 | 15 ms | 1,319 ms | 3,934 | 2 |
| 16 | 232 to 269 | 13 ms | 970 ms | 4,000 | 1 |
| 32 | 102 to 147 | 12 ms | 937 ms | 4,000 | 1 |

The 16-lane pass left the same first-check coverage as 32 with half the step count. Eight lanes missed 66 workspaces in the first pass even with exactly 4,000 nominal slots. A user should look at the slowest lane and oldest unchecked work. The average conceals uneven placement.

On the large mailbox, 20 measured reads after warm-up took 1.1 ms median and 1.5 ms at the 95th percentile for the first 20 rows. Seven queue counts and ages took 34.3 ms median and 39.6 ms at the 95th percentile. These exclude worker scheduling, network, delivery, provider and authentication latency.

## A fixed choice under uncertain latency

The [stress model](../../scripts/benchmarks/delivery-capacity.mjs) pairs the same 4,000 continuously eligible workspaces and service times across six choices. It counts distinct first visits within two ticks. Each group of four consumes 6 ms for selection plus the slowest service time. No new group starts after 40 seconds. Each trial draws a slot independently of duration. The model omits churn, infrastructure contention, lock delays, failures and recovery. It cannot establish a service level.

| Regime | Uniform base time | Additional delay | 8 lanes | 16 lanes | 32 lanes |
| --- | --- | --- | ---: | ---: | ---: |
| Local | 15 to 65 ms | 400 ms on 0.5% | 4,000 | 4,000 | 4,000 |
| Mixed | 80 to 220 ms | 900 ms on 1% | 4,000 | 4,000 | 4,000 |
| Slower | 220 to 620 ms | 1,100 ms on 3% | 3,777 | 4,000 | 4,000 |
| Outage | 800 to 1,800 ms | 4,800 ms on 12% | 704 | 1,492 | 2,969 |

Each entry is the smallest number reached among 32 held-out seeds, 1025 through 1056. Requiring a single width before observing latency, [Systems Pro](https://github.com/mosnin/systems-pro/commit/2a43ecd143eb8410d6435496d3a6e59139937e8f) minimized worst-case active delivery steps among successful paths across the first three regimes. It chose 16 lanes, 32 steps across two ticks, with at most 64 simultaneous checks. The initial 96 scenarios and the separate 96 held-out scenarios gave the same choice. Including the outage made every available choice infeasible. Slow or pause the workload and investigate the dependency in that case. No test increases the deployed default.

### Reproduce the model

Set `SYSTEMS_PRO` to a reviewed checkout. The solver returns a planning result and never authorizes dispatch.

```sh
node scripts/benchmarks/delivery-capacity.mjs --holdout
node scripts/benchmarks/delivery-capacity.mjs --systems > /tmp/scalar-design.json
node "$SYSTEMS_PRO/src/bounds.cjs" /tmp/scalar-design.json
node scripts/benchmarks/delivery-capacity.mjs --systems --holdout > /tmp/scalar-validation.json
node "$SYSTEMS_PRO/src/bounds.cjs" /tmp/scalar-validation.json
node scripts/benchmarks/delivery-capacity.mjs --systems --holdout --incident > /tmp/scalar-outage.json
node "$SYSTEMS_PRO/src/bounds.cjs" /tmp/scalar-outage.json
```

For the database fixture use only an empty disposable PostgreSQL 17 instance with pgvector and the reviewed schema. The load test requires the literal loopback URL in its guard as well as all three opt-in flags. Keep delivery credentials absent. Compare several populations and provider sandbox timings before choosing a production width.
