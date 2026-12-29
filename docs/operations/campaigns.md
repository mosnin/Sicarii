# Campaigns and evidence review

Campaigns groups the people, brief, timing and messages for a specific audience. A campaign determines which steps are due. Every message still goes through the [Outbox](delivery.md), where sender policy, contact permissions, current evidence and final capacity decide what may be delivered.

## Prepare a sequence

1. Open Campaigns in the active Admetos workspace. Check that the intended brief and sender rules in [Knowledge](sales-development.md) are current.
2. Create a draft with a name, audience and a specific request for the reader. Select one to six emails and a gap of 1 to 60 days before each follow-up.
3. Enroll the intended people. At most two active enrollments per company share a campaign. Scalar groups by company record, falling back to the work email domain when no company is linked. Suppressed or invalid addresses stay out.
4. Review the message in Outbox. A draft campaign can be prepared in advance. A person activates or resumes the campaign. Autopilot needs a separate admin mandate and eligible senders. Pausing a campaign stops scheduled drafting. For an urgent delivery stop, pause workspace sending and review any reservations already made.
5. Use **Outcomes** to compare replies, meetings and adverse results with the observation window shown. A booked meeting needs its own evidence.

## Assess an open draft

Open **Draft review** and choose a subject. Review both the text and its context. A sentence with a source can still overstate what the evidence means for this particular reader.

| Result | What to check |
| --- | --- |
| Source matched | Follow the link in Outbox. Read the complete source and its expiry. Only the highlighted text matches a current, human-approved statement. |
| Needs evidence | Remove the claim, restore the exact approved wording or have an authorized person review and publish a source. Check the recipient again before approving. |
| No claims flagged | Check personal details, promises and claims yourself. The detector is a limited English-language aid. It can miss misleading statements or flag an ordinary number. |

The check compares complete sentences and lines. A nearby percentage, similar wording, a web address or a remark in the brief cannot approve a claim. A price, named customer, comparison, measured result or guarantee can trigger review. Unsupported drafts stay out of batch selection. Changing a source, even republishing identical wording under a new approval, can invalidate an earlier decision. The sender checks the evidence again at reservation. A provider may already have received a message if a source is withdrawn after that point.

## Control concurrent changes

Editing the brief, audience segment, number of steps or timing holds open drafts for review. Changing the name alone preserves approvals. A second operator who saves an older revision receives a conflict and must reload the current campaign. Expand **Campaign history** to see the most recent ten changes, who made them and the counts of affected drafts and sequences. Earlier campaigns can lack historical receipts. Changes before this feature was installed are not reconstructed.

A retry rechecks the current company limit, address and suppression list. It resumes up to 500 eligible enrollments, oldest changes first. Check how many were skipped or remain, and review those people before another retry. Inbound history and permission are checked again before writing and at reservation. A stopped sequence for a reply, a manual removal or an opt-out cannot be restarted with a writer retry.

Removing a person stops that sequence and cancels reversible drafts. Archiving is permanent. Delivery history and ambiguous provider outcomes still require reconciliation. Never assume an uncertain message failed.

## Use an agent

Use the [Scalar Outbox skill](../../plugins/scalar/skills/scalar-outbox/SKILL.md). Through Admetos MCP use the registered Scalar prefix, for example `scalar_sales_review_copy`. For a direct Scalar connection the tool is `sales_review_copy`.

- Start with `{"campaignId":"campaign_id"}`. The first page defaults to ten drafts. Increase `limit` to at most 20.
- A nonempty `next` continues as `after`. Send `expectedRevision` and `expectedKnowledgeRevision` from that result. Each page is a fresh read. Refresh when a person edits a draft or a source expires.
- For one exact set, specify the outbound message IDs in `stepIds` and the corresponding versions in `draftRevisions`. Use the revision returned by the campaign, not the sequence position. Do not combine selection with a cursor or limit.
- Check `state`, `issues` and `sourceIds`. Only load the specific message when a person needs the text. Keep recipient addresses and message content out of activity logs. A stale revision requires a fresh review.
- The signed application also accepts `POST /api/campaigns/review-copy` with the current workspace marker and the same fields. This endpoint uses stored drafts. It accepts no arbitrary text, grant or reviewer identity.

```json
{
  "schemaVersion": 1,
  "campaignId": "campaign_id",
  "expectedRevision": 4,
  "expectedKnowledgeRevision": 9,
  "stepIds": ["draft_a", "draft_b"],
  "draftRevisions": [2, 0]
}
```

A read never signs an approval. A draft request for an already pending one-off message reuses the existing draft. A held, scheduled or uncertain message requires reconciliation first. When a call fails, check the Outbox and wallet receipt before retrying. An unresolved charge remains protected from replay.

## Check operations

The [telemetry receiver](telemetry.md) accepts the fixed campaign operation names and agent tool names. It rejects payloads containing recipients, quotations, subject lines, reviewer IDs, source URLs and campaign IDs. Review content and source receipts stay inside the authorized workspace.

The signed local test uses synthetic recipients, a paused sender and the real Admetos gateway. It checks conflicting edits, a mixed batch, the exact quotation and a change to the brief. PostgreSQL tests also cover a withdrawn source, an expired grant, a replaced grant, overlapping enrollment and repeated writers. These tests never authorize a live campaign.
