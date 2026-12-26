# Four ways through Scalar

Start with the buyer decision. Each path below names the evidence needed to proceed and the action to take when it changes. These are acceptance criteria for a release. See the [product map](README.md) for what is implemented and [ownership across Admetos](portfolio.md) for the integration evidence.

A person signs in through Admetos and selects an organization. An agent needs an active grant for the same organization and the specific operation. A link, a saved task and a previously valid token all require a fresh access check. If the check fails, stop and return to the requested page only after authorized sign-in.

## 1. Record a commitment

A buyer agrees to review a proposal on Tuesday. The seller can record that commitment in CRM without starting research, a project or a campaign.

```mermaid
flowchart LR
  A[Open the buyer in CRM] --> B[Check company and opportunity]
  B --> C[Record owner, evidence and due date]
  C --> D{Commitment still current?}
  D -->|Yes| E[Review the next action]
  D -->|Changed| F[Correct or reopen the deal]
  F --> G[Publish the new revision]
  G --> H[Check the consumer receipt]
```

Keep the deal ID stable. A won deal needs an amount and currency. If the buyer withdraws, the newer revision must replace the earlier result for each authorized consumer. Counting the correction as another sale inflates revenue. Confirm collection separately with Finance.

**Finish when** the seller sees the next action, the deal has one current interpretation and the installed consumer has applied that revision. Without a consumer, the CRM decision stands on its own.

## 2. Research an account with a team

The project owner gives each account a stable task key and sets a slot limit. An agent claims ready work, checks the available budget and describes only the tools needed for that account.

```mermaid
flowchart TD
  A[Claim a ready task] --> B{Existing verified account?}
  B -->|Yes| C[Open the CRM record]
  B -->|No| D[Search companies and check the exact domain]
  D --> E{One matching company?}
  E -->|No| F[Hold for identity review]
  E -->|Yes| G[Review the company]
  G --> C
  C --> H[Look up the person and work address]
  H --> I{Full name and domain agree?}
  I -->|No| F
  I -->|Yes| J[Review the person and check suppression]
  J --> K[Return a record or receipt reference]
```

Use `sales_accounts` to narrow the market. A company search is a shortlist. Check the exact domain before adding a company. Use `sales_prospects` for people and `sales_email` for work address discovery or a separate mailbox check. Each paid lookup has its own ceiling, authorization and receipt. A catch-all result can apply to a nonexistent person.

A workspace administrator reviews the import. When both receipts are current, the administrator can link a new contact to the exact company. Leave the link off to save independently. If evidence conflicts, keep the records separate. If the provider is unavailable, work from an existing verified record or hold the task. An unresolved charge stays on the ledger. [Research and receipts](../operations/research.md) explains the six-hour review window and the UTC spending day.

**Finish when** each accepted record has a source, the task has a concise result, and the next reviewer can see what remains uncertain. Saving an address gives no permission to send.

## 3. Approve one message and process a reply

An authorized reviewer checks the offer, claim sources, sender and draft. The sending service must check current eligibility again when the message is due.

```mermaid
flowchart TD
  A[Review current sources and offer] --> B[Check mailbox, domain and warmup limit]
  B --> C[Review draft and recipient]
  C --> D{Eligible at send time?}
  D -->|No| E[Stop or hold with a reason]
  D -->|Yes| F[Submit once]
  F --> G{Provider result known?}
  G -->|No| H[Reconcile before another attempt]
  G -->|Accepted| I[Record provider ID and watch for replies]
  I --> J{Recipient response}
  J -->|Objection| K[Suppress and stop pending outreach]
  J -->|Interest| L[Assign a human next step]
  J -->|Unclear| M[Pause for review]
```

Follow the [sender setup and recovery guide](../operations/mailboxes.md). Cloudflare bills a confirmed registration separately. AgentMail requires a verified inbound request. Changing a reply requires fresh review.

Keep approval narrow. A source change, a reply, an opt-out, a workspace pause or exhausted sender capacity can invalidate the next step. A new mailbox must follow domain verification and volume limits. Never use artificial exchanges as evidence of recipient interest.

**Finish when** the team can trace the draft, decision and provider result, and any reply has an owner. Verify that an objection stops the next queued message. A provider acceptance alone proves neither delivery nor buyer intent.

## 4. Recover an interrupted task

An agent loses its connection after a provider call. The supervisor opens Sales desk, then Operations. Check the task revision and the separate transaction receipt before releasing any dependent work.

```mermaid
flowchart TD
  A[Read owner, revision and lease] --> B{Did an external action start?}
  B -->|No| C[Revalidate permission and requeue safe work]
  B -->|Yes or unknown| D[Keep the task held]
  D --> E[Compare the local attempt and provider receipt]
  E --> F{Do both agree?}
  F -->|No| G[Escalate with the receipt ID]
  F -->|Yes| H[Record the confirmed result]
  H --> I{Consumer missing a revision?}
  I -->|Yes| J[Replay the event only]
  I -->|No| K[Continue eligible work]
```

A lease protects the right to report. Its expiry says nothing about whether money moved or mail left. Revocation stops new work for that principal. An operator can inspect the result under their own grant. Keep contact data, message bodies and credentials out of task summaries and telemetry.

**Finish when** the task history, financial receipt and authorized consumer state agree where applicable. See [project recovery](../operations/projects.md#recover-safely) and [workspace operations](../operations/telemetry.md#workspace-operations).

## Decision owners and evidence

| Decision | Responsible person or service | Check before continuing |
| --- | --- | --- |
| Choose a workspace | Admetos Accounts | [Session and organization](../../src/lib/admetos/session.ts) still match. |
| Set an objective | Project owner | [Intake](../../src/lib/sales/work-intake.ts) has stable keys and valid prerequisites. |
| Delegate work | Fleet supervisor | [Assignment](../../src/lib/sales/work-dispatch.ts) has a current owner, revision and deadline. |
| Source a candidate | Researcher | [Receipt](../../src/lib/sales/research-review.ts) is reviewable and the identity matches. |
| Maintain the account | Seller | [Company review](../../src/lib/sales/research-company.ts) found no conflicting company. |
| Review claims | Knowledge reviewer | [Evidence](../../src/lib/sales/knowledge.ts) is approved and current. |
| Prepare a sender | Sending administrator | [Domain and mailbox](../../src/lib/sales/domains.ts) have a confirmed state. |
| Prepare a message | Seller | [Draft](../../src/lib/outreach/writer.ts) fits the offer and playbook. |
| Authorize delivery | Reviewer and sending service | [Gate](../../src/lib/outreach/gate.ts) still permits the next action. |
| Submit once | Sender | [Attempt](../../src/lib/outreach/sender.ts) has a definitive outcome or a hold. |
| Process a reply | Inbox owner | [Reply handler](../../src/lib/outreach/reply-handler.ts) stopped or transferred the conversation. |
| Correct a deal | Seller | [Deal revision](../../src/lib/deal-updates.ts) reflects current buyer evidence. |
| Share a revision | Admetos Events and installed consumer | [Outbox](../../src/lib/admetos/outbox.ts) and consumer receipts refer to the same revision. |
| Inspect operations | Workspace operator | [Queue and trace coverage](../../src/lib/sales/operations.ts) separate known outcomes from missing evidence. |
