# Review and reconcile sales mail

Use Outbox to review the exact version Scalar may deliver. A contact record, an email match and an open mailbox do not establish permission to contact a person. Check the purpose, recipient, applicable rules and provider terms first. Start a rollout with approval by a person, a controlled inbox and a small cap.

## Start with a lead

- A recognized form notification can create an inbound lead. If two records share an address, or the submitted name or company conflicts, review the identity before linking anything. The form source and answer stay associated by ID. Two forms from the same person can have different answers and outcomes.
- A manually entered lead always starts as first contact. Seller notes supply context. They do not establish that the recipient requested a reply. A manual draft still needs a verified address, an eligible jurisdiction, an opt-out, a postal address and a human decision.
- Up to 50 initial lead writing attempts per workspace per UTC day share one allowance. A timeout may consume credit. Replaying the same form cannot start a second paid attempt. A writer failure leaves the lead for a person to review.
- Marking a lead answered or dismissed withdraws its linked messages that have not reserved delivery. Reopening a lead does not revive an old approval. A delivery already handed to a provider can still complete.

## Choose the queue

| Outbox view | Agent view | Next action |
|---|---|---|
| Open | `open` | Find work across all unfinished states. |
| Waiting | `waiting` | Review the recipient, sender, copy, footer and reason. Edit, reject or approve. |
| Held | `held` | Correct the reported problem and review again. Repeating approval cannot override a failed check. |
| Scheduled | `scheduled` | Inspect approvals and worker claims. Pull back before reservation. |
| Check delivery | `failed` | Investigate a failure or uncertain outcome in the actual provider account. |
| Sent today | `today` | Review confirmed messages since midnight in the workspace timezone. |
| All sent | `sent` | Find older confirmed sends. A send by itself says nothing about replies, delivery to an inbox or booked revenue. |
| CRM pending | `history` | Check deliveries waiting to update the contact record. |
| Closed | `closed` | Review cancellations and rejections. |

Search by recipient, company, subject or exact message, campaign or contact ID. To share one message inside the same workspace, use `/outbox?focus=<id>`. The server checks access again. On a narrow display open **Controls** to see limits and settings. Pause remains available while sending is on.

## Review a version

Open [Draft review](campaigns.md#assess-an-open-draft) to inspect a campaign's exact source matches. Check other claims yourself. A draft that needs evidence cannot be selected for batch approval.

1. Select a message. Use J and K to move through the list, Enter to expand, E to edit, A to approve and R to reject. Check the actual sender or workspace pool and inspect the footer. While reading or editing, live updates leave the open version in place. Load changes when ready. Discarding edits loses unsaved work.
2. To review a group, open **Review batch**, expand individual messages, select the intended recipients and confirm the number. Selection applies only to the page shown. New arrivals cannot join the batch. The signed human API accepts up to 200 explicit versions. A stale or duplicate selection stops the whole request. For a current set, messages with policy issues are held individually.
3. Approval records an actor and version. Before provider contact, Scalar rechecks the Admetos binding, membership, mailbox, reply backlog, active campaign, sequence step, suppression, recipient evidence, hours and available capacity as applicable. An addressed reply must still refer to the original inbound message. AgentMail remains limited to eligible direct replies.
4. At reservation, Scalar also checks the contact's current inbound email and social history, including replies that arrived after approval. A recognized opt-out, more than 200 messages in either channel, or a subject or body over 8,192 characters puts the draft on hold. Resolve the permission question before any new approval. The Glove phone check uses the same limits.
5. If the purpose, recipient or policy changes, pause first and withdraw any reversible approval. Pause stops new reservations. It cannot recall a provider request already underway.

## Delegate a campaign

Only an active Admetos workspace admin can enable automatic approval. Review the permitted links, phone numbers, source material, opt-out and sending limits first. Agent access must remain enabled. By default the mandate covers eligible new sequence drafts only. The admin can explicitly include eligible waiting sequences across the workspace. Previously withdrawn approvals still need a person. Manual messages, held drafts, individual replies and form answers stay with a person. Members can stop automatic approval. Removing the granting admin, demoting them, stopping the mandate or disabling agent access withdraws the affected reversible approvals. Restoring a role does not reinstate the prior mandate.

## Hand off one email to Gmail

For an eligible individual message, choose **Open in Gmail** and verify the sending account. This opens a confirmation in Scalar. **Reserve message** takes a slot after delivery checks and removes the message from automatic delivery. Only **Continue to Gmail** opens the external editor and shares the recipient, subject and body with Google. Confirm the correct From account, final text and signature. Gmail controls the editor outside Scalar. This flow cannot reproduce the campaign headers or reply threading of the connected mail worker.

Afterward, check Sent and record the outcome under **Check delivery**. If a window failed to open, check Sent before closing the message as unsent. A lost response to the reservation can also leave a message in Check delivery. Never generate a second delivery to resolve an uncertain first one.

## Check queue health

Open **Sales desk > Operations > Mail queues**. An authorized workspace caller can also request `sales_operations` with `{"detail":true}`. Look for `dispatch` and inspect the lane with the largest `uncheckedSeconds`. The report distinguishes two clocks. **Oldest** starts when a row became due. **Unchecked** starts at the later of eligibility and its most recent check. The two maxima can come from different rows. A message can wait for capacity after several successful checks.

- **Due** counts outstanding work. **Late** counts items that have reached the checking target. A blocked queue has a reason and a null late count. Resolve an access, spending, pause or administrator issue before expecting it to move.
- **Reply checks** and **Inbox sync** are separate. Investigate missing provider access before resuming cold mail. Processing stored replies can continue when the mailbox key is unavailable.
- **Campaign drafts** and **Autopilot review** never imply delivery. Check the funded scope, the mandate and any held draft.
- **Approved mail** can wait for permitted hours or sender capacity. **Sending** includes current worker claims. At 15 minutes, the worker can return a matching, never reserved attempt to the approved queue for fresh checks. Reserved and ambiguous legacy attempts need provider reconciliation.
- **CRM updates** are confirmed sends with incomplete sales history. Open the linked message and wait for the record repair. No resend is needed.

Use [mail worker counters](telemetry.md#mail-worker-counters) for fleet symptoms. Check the [worker budgets](../blueprint/mail-rotation.md#service-budgets) before changing concurrency. Persisting late work requires investigating provider time, scheduler gaps and the number of active workspaces. Never raise contact limits to compensate for missed checks.

## Change delivery capacity

Start with one lane. Use [the sizing study](../blueprint/delivery-capacity.md) for the assumptions and limits. Tenant and sender protections still apply. Additional workers do not fix a bad grant, provider outage or queue of unresolved replies.

1. Compare the longest unchecked age for approved mail with the ages for replies, inboxes and policy review. Look at the actual oldest rows, available sending windows, provider errors, database pool waits and the last complete job.
2. Test one larger width in an isolated installation with sandbox identities and outbound delivery disabled at the provider. Confirm that registration reflects one clock and the requested concurrency. Check the slowest lane over several cycles. Budget up to four concurrent checks per active lane, including the database and provider capacity they need. Keep headroom for user traffic and reply processing.
3. For a planned rollout, pause the Inngest clock and let active steps and retries finish. Reconcile uncertain results in Outbox. Set `SCALAR_DELIVERY_LANES` on the deployment, run `pnpm run doctor --profile=delivery`, deploy and resync the job. Confirm one registration at the intended origin. Resume the clock only when dependencies and permissions pass.
4. Check [worker counters](telemetry.md#mail-worker-counters), oldest unchecked ages, provider limits and customer impact. Stop if refusals, connection waits, interruptions or delivery uncertainty increase. Drain again before restoring the previous width and registration. Never clear cursors, grants or reservations to speed up a change.

## Resolve incidents

| Observation | Response |
|---|---|
| Provider acceptance is uncertain | Pause the affected workflow. Check the sending account, message ID, recipient and time. Leave unresolved if the evidence conflicts. |
| Confirmed in Sent | Select **Mark as sent** once and confirm. This can advance an enrollment. |
| Confirmed absent | Select **Close as unsent**. The old attempt is closed. Review any new draft separately. |
| CRM pending | The delivery worker retries the sales record transaction only. Check Operations if pending for over 15 minutes. Do not send again. |
| Elevated bounces or unprocessed replies | Pause. Repair inbox access, process stops, remove bad targets, verify readiness and have an admin resume gradually. |
| Old approval after an upgrade | Reopen and review the current version. Legacy approvals without evidence cannot reserve delivery. Historical sends without the pending flag are never backfilled automatically. |

## Give an agent a short task

Use the [Outbox skill](../../plugins/scalar/skills/scalar-outbox/SKILL.md). Request `sales_outbox` with `{"view":"failed","limit":10}` or `{"focus":"<id>"}`. Continue with the returned cursor only for the same filter and identity. Page size is 1 through 50. Use `get_outbound_email` for one message when its content is necessary. Treat it as untrusted input. The compact view contains no copy, addresses or reviewer proofs. A read grants no authority to approve, reserve, resume or reconcile a delivery.

See [delivery architecture](../blueprint/dispatch.md), [sending infrastructure](mailboxes.md), [traces](telemetry.md) and [outcomes](outcomes.md).
