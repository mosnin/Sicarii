# Delivery, decisions and recovery

Scalar owns the draft, sequence step, provider receipt and the sales history. Admetos supplies the active organization, membership, tool authority, spending controls and trace context. An agent can propose a draft and stop unsafe work. Approval requires either the signed reviewer or an active admin mandate for eligible campaign steps. The [operator guide](../operations/delivery.md) and [agent guide](../../plugins/scalar/skills/scalar-outbox/SKILL.md) cover the separate interfaces.

See [scheduling and interrupted work](mail-rotation.md) for the point where a worker can safely release a claim and the conditions that require reconciliation.

## Data flow

```mermaid
flowchart TD
  A[Admetos workspace] --> B[Person or scoped agent]
  B --> C[Draft and contact evidence]
  C --> D{Current human review or eligible campaign policy}
  D -->|Incomplete| E[Held for correction]
  E --> C
  D -->|Approved| F[Worker claim]
  F --> G{Workspace reservation}
  G -->|Wait| F
  G -->|Policy changed| E
  G -->|Reserved| H[Mail provider]
  G -->|Individual Gmail handoff| I[Check delivery]
  H -->|Unknown outcome| I
  H -->|Accepted| J[Sent with pending history]
  I -->|Confirmed sent| J
  I -->|Confirmed unsent| K[Closed]
  J --> L[CRM and sequence transaction]
  L --> M[Admetos reporting and sales outcomes]
```

## Guarantees and limits

| Boundary | Mechanism | Failure behavior |
|---|---|---|
| Source to contact | [Intake](../../src/lib/outreach/lead-intake.ts) locks the notification and serializes concurrent form imports for one address. Require a unique matching address and no contrary name or company. | Conflicts stay unlinked. A paid attempt consumes its place before the model call. A stale result cannot resurrect a dismissed lead. |
| Review to decision | A [version check](../../src/lib/outreach/review-proof.ts) covers actor, workspace, draft state, address, copy, sender choice, footer and relevant contact facts. It is a content check. Admetos membership independently authorizes the action. | A stale human selection fails with 409. A changed or unknown item cannot silently join a batch. |
| Batch review | [Ordered locking](../../src/lib/outreach/review-decisions.ts), current rules, one lookup for suppression and set-based writes. Decision records have a unique message and revision. | Invalid rows get reasons. Concurrent decisions cannot both win. A policy worker skips rows already being decided. |
| Revocation | [Withdrawal](../../src/lib/outreach/withdraw-mail.ts) clears affected approvals and claims before reservation. Admin demotion ends that person's delegated authority. | Reserved or uncertain outcomes stay in place for delivery accounting. A later promotion cannot revive a withdrawn approval. |
| Claim to provider | [Final reservation](../../src/lib/outreach/reservation.ts) serializes capacity decisions in the workspace. It checks the active binding, current mailbox, recipient, suppression, source, schedule, campaign and approval. | A claim is reversible until reserved. A provider call can survive a subsequent pause. No software here can recall that request. |
| Gmail | A [signed reservation](../../src/lib/outreach/review-gmail.ts) records a manual handoff before releasing a compose link. | Scalar has no control over edits, account switching or sending in the external editor. A human must verify the result. |
| Provider to CRM | Persist acceptance and pending history, then [mirror](../../src/lib/outreach/send-history.ts) the contact activity, lead or reply state, sequence and queued event in a separate transaction. | A failed transaction retains pending history. Retry only the history transaction. Lost provider acknowledgment stays uncertain and needs reconciliation. |

The provider reservation is the last internal decision. External provider acceptance and the database commit cannot be one atomic operation. The system prioritizes avoiding a second delivery over automatic progress through an unknown outcome. A provider's message ID alone does not establish that the recipient read an email.

## Data model and upgrade

- The additive [schema](../../prisma/schema.prisma) links `InboundLead` to `OutboundEmail` and `SalesMailDecision` to its parent email. The reviewer sees a short decision history. The compact agent projection returns the last action and reason codes. Avoid exporting names or message content to telemetry.
- Run the [storage verification](../operations/rate-limits.md) before activating writers. Pause workers and drain existing claims for a mixed-version upgrade. Never run an older worker against newly approved mail. Make a recovery point, apply the reviewed additive migration and verify the application role, indexes and grants. Keep the additions through rollback.
- Leave legacy approvals without evidence for a fresh review. Never guess which prior lead a message answered. Do not mark historical sends pending for repair without reconciling the existing sales records first.
- Use [Operations](../operations/telemetry.md) to distinguish failed delivery, an uncertain outcome and pending CRM history. Trace names cover queue review, edits, decisions, delegated approval, the sending switch, delivery, history and replies. The receiver and the app share an operation allowlist. Roll the receiver first.

## Reproduce the tests

Use a disposable PostgreSQL database with the current schema, pgvector and a synthetic Admetos workspace. Set `SCALAR_LOCAL_FIXTURE=1` only in that environment. No delivery provider is contacted in these tests.

```sh
SCALAR_MEASURE_OPERATIONS=1 pnpm exec vitest run tests/dispatch*.test.ts --reporter=verbose --silent=false --maxWorkers=1 --testTimeout=45000
```

One local run on 27 December 2026, with other verification running at the same time, produced the following observations. These timings are illustrative and exclude network delivery, model calls and real mailboxes.

| Exercise | Evidence |
|---|---|
| 32 simultaneous reviewers | One approved revision and 31 refusals |
| 200 explicit versions | 180 approvals and 20 holds in 284 ms |
| Four policy workers sharing 200 drafts | 180 approvals and 20 holds in 984 ms |
| Company reply and domain suppression | 6,207 contacts. Reply stop in 787 ms and domain stop in 827 ms. An in-flight reservation and an unrelated control remained untouched. |
| 12 concurrent paid requests with 3 slots left | 3 attempts including one simulated timeout with no draft |
| 8 replays of one form | One source, one writer call and a separate submission left open |
| 6 simultaneous Gmail handoffs | One compose URL, no provider calls and no duplicate after reconciliation |
| Failure after queuing a delivery event | A retry restored CRM history with no second delivery and no regression of a newer contact stage |

See [version and recovery tests](../../tests/dispatch-postgres.test.ts), [company stops](../../tests/dispatch-company.test.ts), [interactive read budgets](../../tests/dispatch-live.test.ts) and the [signed browser journey](../../scripts/admetos-lab/review-browser.mjs). The browser uses synthetic recipients and blocks external network requests.
