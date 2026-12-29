# Scheduling and recovery for sales mail

Review from 28 December 2026. This design runs inside Scalar's existing scheduled workers. Admetos supplies organization and actor authority. Scalar owns the queues, decisions, history, delivery reservations and suppressions. See [operator actions](../operations/delivery.md#check-queue-health) and [the delivery contract](dispatch.md).

## What gets a turn

A busy workspace can fill an entire page of records. Reading a fixed prefix again on the next tick can keep a smaller queue out of view indefinitely. Scalar first [rotates workspaces](../../src/lib/outreach/rotation.ts) and then [shares the available row checks](../../src/lib/outreach/row-turns.ts). Each queue has one durable position. When approved mail uses multiple [delivery lanes](delivery-capacity.md), each lane has its own position.

1. Match an active workspace to the configured Accounts issuer and the relevant eligibility predicate. A short row lock serializes choosing and advancing the position, including wraparound. A missing or deleted previous ID still defines the next position.
2. Select a small group, normally four. Persist its workspace IDs and expiry with the new position in the same SQL statement. Release the lock before making any business decision or contacting any provider. A receipt carries no permission to process a message.
3. Give each selected workspace one turn before using spare checks for second and subsequent rounds. Stop at the row, workspace or time budget. The delivery queue keeps at most one in-flight provider call per workspace within a pass. The final reservation checks current authority and capacity again.
4. Keep the last primary group until another group replaces it or this pass acknowledges it. A process exit leaves a record with an expiry four minutes from selection, using the database clock. The next eligible pass offers at most one expired group another check, counting against its normal allowance. It rechecks issuer, membership of the workspace in the active set, and the queue predicate. Smaller passes can split the receipt. Concurrent consumers cannot both take the same recovery opportunity.
5. Consume that extra opportunity once. A second interruption cannot pin every future run to the same workspaces. The ordinary rotation still includes their outstanding business records. Additional rounds do not reserve another recovery opportunity. They use a compare-and-set position update only when the first pass did not fill a workspace page or recover a prior group.

Successful selection, beginning a check, reaching a provider and confirming delivery are different events. Approval, payment, mailbox credentials, contacts, domains and message IDs are absent from the scheduling receipt. Expired receipts wait for the next pass on the same queue and issuer. Review outstanding receipts when permanently removing an issuer.

## Within a workspace

For approved mail the time key is the latest of creation, approval, scheduled opening and last check. A fresh reply or inbound lead answer receives a ten minute priority adjustment once after approval. The priority never opens the sending window early. A deferred row goes to the back by its new attempt time. The remaining tie breakers are attempt time with nulls first, creation time and ID.

Campaigns use the latest of creation, due time and last offer. The writer revalidates the enrollment and campaign before drafting. Inbox retries and pending history also rotate on the timestamp of the last check. Reconciliation touches only pending history for confirmed sends. It cannot call a mail provider.

The [additional PostgreSQL indexes](../../scripts/mail-indexes.mjs) preserve the order and predicates. The deployment script builds them concurrently after additive changes. The [read-only storage check](../../scripts/verify-storage.mjs) verifies readiness, column order, expression, priority interval, null handling and filters. Check both deployment and storage reports before rolling out workers. A failed concurrent build may leave an invalid index under the desired name.

## Service budgets

These are admission limits for a scheduled pass. A slow in-flight request may finish after the budget. Authorizations, quiet hours, warming limits, reply processing, stopped sequences, capacity and provider health can reduce throughput further.

| Queue | Interval | Maximum work per pass | Start budget | Flag after |
| --- | --- | --- | --- | --- |
| Stored reply checks | 10 min | 100 messages | 25 s | 20 min |
| Inbox sync | 10 min | 500 mailboxes | 40 s | 10 min |
| Campaign drafting | 15 min | 400 enrollments, 25 per workspace | 40 s | 30 min |
| Autopilot review | 5 min | 500 workspaces, 100 drafts each | 20 s | 10 min |
| Approved mail | 5 min | 500 workspaces per lane, up to 20 rows each, subject to the [shared attempt budget](delivery-capacity.md) | 40 s per lane | 10 min |
| Interrupted sends | 5 min | 100 workspaces | 10 s | 15 min from claim |
| CRM updates | 5 min | 50 messages | 15 s | 15 min |

Stored replies and recovery from past attempts can run when the mailbox secret is absent. A scheduled draft still needs its writer configuration. The send clock checkpoints recovery, approval and delivery independently. Retrying delivery cannot repeat an already checkpointed approval.

## Capacity and fairness

For a fixed, finite set of N eligible workspaces, a single ordered walk issuing K primary turns with no extra rounds serves each either floor(K/N) or ceil(K/N) times. This follows by splitting the walk into complete circuits and a prefix. It bounds primary assignments only. It does not apply unchanged to concurrent changes in eligibility, interruptions, secondary rounds or completed outcomes.

With the default single delivery lane and 500 workspace turns per scheduled pass, 4,000 continuously busy workspaces need at least eight passes for a full primary circuit, or 40 minutes of capacity at a five minute cadence. A ten minute checking target in that scenario needs at least 2,000 workspace turns per five minutes before allowing for provider time. This is a scaling constraint. Do not use the default pass as evidence of a corporate service guarantee. Monitor the oldest unchecked work and measure provider durations under controlled load before increasing concurrency. Keep recipient limits independent of throughput.

The following fairness experiment holds the original 100-slot limit fixed to compare selection policies. For the scheduled 500-slot worker use the [capacity experiment](delivery-capacity.md). Run `node scripts/benchmarks/mail-rotation.mjs`. The deterministic model runs 288 passes with at most 100 primary slots. It compares a fixed-prefix counterexample with a durable walk, never attempts delivery and never reads customer data. Jain's index is the square of the total count divided by N times the sum of squared counts. A value of 1 indicates equal counts.

| Busy workspaces | Passes to first full circuit | Fixed prefix index | Durable assignment index |
| ---: | ---: | ---: | ---: |
| 8 | 1 | 1 | 1 |
| 211 | 3 | 0.473934 | 0.999987 |
| 4,000 | 40 | 0.025 | 0.996923 |
| 12,000 | 120 | 0.008333 | 0.96 |

When the last four slots failed on every pass, ordinary rotation started checks in only 3,840 of 4,000 workspaces. The extra recovery opportunity covered all 4,000 in 42 passes. Both runs started 27,648 checks. Each tick in the model occurs after the recovery delay. A different test used 128 seeds per size with one to 25 groups per tick and an 8% chance of losing the last group. At 12,000 workspaces the range was 11,896 to 11,984 workspaces started without recovery and 11,996 to 12,000 with recovery. There is no completion guarantee after a repeated interruption.

## Measurements on PostgreSQL 17

A disposable database held 180,000 approved messages in 5,001 workspaces. One workspace had 100,000 messages, the rest had 16 each, and 1,001 workspaces were paused. Eight concurrent selections of 500 identified all 4,000 eligible workspaces exactly once in 49 ms. A separate 500-workspace pass fetched identifiers and called a local counter once per workspace in 555 ms. The provider was never invoked.

| Query on the largest workspace | Median | 95th percentile | Maximum |
| --- | ---: | ---: | ---: |
| First 20 approved rows | 1.2 ms | 3.7 ms | 5.8 ms |
| Seven queue counts and ages | 42.4 ms | 56.9 ms | 63 ms |

These are 20 measured local iterations after one warm-up. Earlier measurements without the custom order index had 56.4 ms median and 77 ms at the 95th percentile for the first 20. Machine load differed. This comparison is directional. It excludes transport, provider response, consent review, payment and successful delivery.

Reproduce with [the guarded load fixture](../../tests/rotation-load.test.ts) and an empty disposable database. [The PostgreSQL tests](../../tests/rotation-postgres.test.ts) also cover 52 combinations of uneven demand and caps, overlapping cursors, removed workspaces, repeated failures, a partial recovery page, a lost current grant, delayed older records and uncertain provider reservations. [Worker tests](../../tests/rotation-jobs.test.ts) exercise credential loss, step replay and counters. [Trace fields](../operations/telemetry.md#mail-worker-counters) describe the aggregate signals.
