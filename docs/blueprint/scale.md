# Measure sales workloads

Run [the complete rehearsal](../operations/migration.md#measure-larger-workspaces) with Docker and PostgreSQL 17. Every run creates its own empty databases and restores a two-organization fixture. Run it on a separate machine from a customer deployment. Include the fixture sizes, selected commit and machine limits with any comparison.

## What counts as a pass

- [Workspace reporting](../../tests/analytics-volume.test.ts) compares 90 UTC dates with the preceding period. Of 100,000 accepted messages, 5,000 have direct reply evidence and 5,000 more have ambiguous replies. The observed range is 5% to 10% for this fixture. Three successive reads must agree. At 100,001 the count remains exact and the attribution panel stops.
- [Campaign reporting](../../tests/outcomes-volume.test.ts) runs a compact, detailed and second compact read on the same snapshot. The campaign endpoint refuses the next send over the attribution limit. Its contract differs from the workspace summary.
- [CRM](../../tests/records-scale.test.ts) reads the first and later pages, measures four query shapes and applies 32 concurrent edits to one version. One writer must commit and the other 31 must get a conflict. A slow page cannot be fixed by accepting stale writes.
- [Mail](../../tests/rotation-load.test.ts) uses 180,000 queued rows and 5,001 synthetic workspaces. The callback records the first turn for a selected workspace and stops. No simulated turn can touch a mail provider. Each active workspace gets a turn before the measured pass limit. Hash distribution changes with each set of workspace IDs.

## How to interpret the numbers

Timings include client and local database work. Shared infrastructure, network delay, authentication, rate limits, provider throughput and cold startup can change the result. Three timings describe individual reads. They cannot estimate a reliable tail latency. The CRM and queue figures use nearest ranks over the indicated small samples. Capture independent runs on target hardware before selecting a service objective.

A partition is a scheduling lane. More lanes can cover more workspaces in one scheduling interval while increasing concurrent database demand. Compare both pass count and elapsed time. Keep the [deployment limits](delivery-capacity.md) and [recovery behavior](mail-rotation.md) in place. Never use these measurements to raise a sender's email quota.

## Example run on 29 December 2026

The rehearsal used the [a4845a9 application](https://github.com/mosnin/Sicarii/commit/a4845a9d6a53ead5f8c2a1cdf0ad0183825c015c), PostgreSQL 17, a four-CPU limit and 16 GiB shared by the host processes. Other development work overlapped parts of the run. The database suite passed 368 checks without skips before the four volume fixtures ran. Times below are in milliseconds.

| Operation | Observations |
|---|---|
| Workspace comparison | 2,415 / 2,590 / 2,039. Activity took 740. Compact JSON used 765 bytes versus 15,129 for the full report. |
| Campaign outcomes | 2,820 / 2,845 / 2,392. Compact responses used 920 bytes and detail used 1,554. |
| CRM pages | Median / p95 across 24 reads per shape. Stable 7.3 / 9.9, label 16.4 / 31.4, filtered 10.2 / 30.7, dense 8.3 / 10.9. |
| Concurrent writes | 171 for the 32 contenders. One committed. |
| Mail queue | Median / p95 from 20 reads. Head 1.6 / 2.8, overview 39.1 / 45.4. |

| Lanes | Workspaces in smallest / largest lane | First pass coverage | Passes to reach all 4,000 | Planning | Sum of pass times |
|---:|---:|---:|---:|---:|---:|
| 1 | 4,000 / 4,000 | 500 | 8 | 1 | 8,228 |
| 8 | 455 / 526 | 3,937 | 2 | 58 | 3,802 |
| 16 | 225 / 273 | 4,000 | 1 | 47 | 1,784 |
| 32 | 102 / 149 | 4,000 | 1 | 61 | 1,555 |

Sixteen was the smallest tested lane count to cover every eligible workspace in one pass. Repeat at the actual pool size and traffic mix. At smaller scales, an extra lane can add more scheduling work than the time it saves.
