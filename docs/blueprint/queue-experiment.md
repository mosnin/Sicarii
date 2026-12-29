# How many briefs can a team finish?

This is a synthetic test of the scheduling policy. It measures elapsed intervals, unfinished work and normalized resource demand. It cannot predict campaign outcomes, spend in dollars, provider throughput or production latency.

## Reproduce

Use Mathematics Pro 1.1.0 from the Pro repository at commit `0c0ff01` and Python 3. Run this from Scalar with the repositories side by side.

```sh
python3 scripts/benchmarks/fleet_replay.py ../pro/mathematics --seeds 16 > replay.json
```

Add `--summary` to omit individual trials. The full JSON includes the workload digest, elapsed ages, completion counts per group and capacity bounds for each resource pool. Inputs and metrics contain no customer data. Every trial runs locally without contacting any provider or allocating funds.

## Method

Each brief visits evidence, qualification and review. A complex account needs two qualification slots and three review slots at once. Other steps need one. One slot per pool is kept in reserve. A seeded draw controls arrivals, residual capacity, the account mix and failed local checks. Only local qualification may retry. A paid lookup or an uncertain send always requires reconciliation outside this experiment.

Within a seed both candidates see the same workload as first-in, first-out dispatch. Backfill allows a smaller job through when an older job cannot fit. Feedback enables that behavior when the measured backlog reaches three times nominal review capacity. One scenario removes all usable review capacity for 30 intervals and injects missing and stale observations. The simulator independently replays every attempt, service order, handoff, retry, cost and slot reservation.

Each group's elapsed age includes unfinished work at its observed age at the horizon. Its final age may be higher. The 95th percentile uses nearest rank within each trial. The limit is three quarters of the horizon, set before replay. A violation in either group blocks promotion, even when its relative performance improves. Higher peak backlog, worse group outcomes, stale measurements, budget failures and lack of strict improvement also stop promotion. A passing trial warrants review only.

For pool p the minimum missing slot intervals equal the positive part of the sum of widths across required attempts minus the sum of available capacity after reserves. Positive values prove the workload cannot clear in the window. Zero leaves handoff time, fragmentation and arrivals unaccounted for.

## Results on 26 December 2026

Each row compares 16 matched trials. Ages are mean trial p95 values in simulation intervals, rounded to two decimal places. Completions are means. The complex column is the range of changes in completed complex briefs across seeds. Review is the number of trials eligible for human review.

| Workload | Policy | FIFO age | Policy age | FIFO done | Policy done | Complex change | Review |
|---|---|---:|---:|---:|---:|---:|---:|
| Pilot | Backfill | 6.38 | 5.75 | 32.00 | 32.00 | +0 to +0 | 15/16 |
| Pilot | Feedback | 6.38 | 6.38 | 32.00 | 32.00 | +0 to +0 | 1/16 |
| Team | Backfill | 15.69 | 13.44 | 300.00 | 300.00 | +0 to +0 | 16/16 |
| Team | Feedback | 15.69 | 13.56 | 300.00 | 300.00 | +0 to +0 | 16/16 |
| Fleet | Backfill | 53.31 | 51.56 | 2400.00 | 2400.00 | +0 to +0 | 16/16 |
| Fleet | Feedback | 53.31 | 51.56 | 2400.00 | 2400.00 | +0 to +0 | 16/16 |
| Review outage | Backfill | 83.19 | 81.50 | 2400.00 | 2400.00 | +0 to +0 | 16/16 |
| Review outage | Feedback | 83.19 | 81.50 | 2400.00 | 2400.00 | +0 to +0 | 0/16 |
| Overload | Backfill | 170.06 | 169.50 | 4217.19 | 4283.38 | +13 to +20 | 0/16 |
| Overload | Feedback | 170.06 | 169.50 | 4217.19 | 4283.38 | +13 to +20 | 0/16 |

At 8,000 briefs, review alone was short by 5,391 to 5,694 slot intervals. The overloaded runs ended with unfinished work. A higher completion count can coincide with an unacceptable wait. Feedback also failed the freshness requirement during the reviewer outage.

Keep arrival order as the default. Check capacity and the oldest blocked accounts before increasing intake. If review is saturated, reserve time for review or narrow the batch. An agent lease is a different resource from a qualified reviewer. More agents alone cannot remove that constraint. Before any change, repeat this comparison using an approved workload distribution with group-specific wait limits and observed service times.
