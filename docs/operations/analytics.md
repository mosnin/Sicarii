# Compare a workspace over time

Open **Numbers > Workspace** at `/analytics` with the intended Admetos workspace active. Start with 30 UTC dates, choose 7 or 90 days, or enter both dates and select **Apply**. The dates in a saved link are inclusive. **Download daily CSV** exports the displayed period with one row per UTC date, including empty days. It contains counts and credit totals only.

Use three views for different decisions.

| Question | View | MCP tool | Unit |
| --- | --- | --- | --- |
| Did activity, completed work and settled costs change? | Workspace | `sales_analytics` | Events, tasks, credits and micro-USD |
| Which inbox or campaign had activity? | Activity | `numbers_summary` | Distinct people per event, in the selected time zone |
| How often did first sends get direct replies? | [Campaign outcomes](outcomes.md) | `sales_campaign_outcomes` | First eligible recipient or company |

## Align time before comparing

For April 1 through April 7 viewed at 13:15 UTC on April 7, the comparison runs March 25 through 13:15 UTC on March 31. Both cover six days plus 13 hours and 15 minutes. Each starts at midnight and excludes the end instant. Closed periods include their final calendar day in full. Check the exact `asOf`, `observedUntil` and `comparisonUntil` timestamps before comparing exports. Later corrections or newly classified messages can change historical counts.

- People, companies, pipeline entries and logged meetings use creation time on existing records. Deleting a record can change an earlier period. Logging a meeting does not prove attendance.
- Sent counts accepted outbound messages, including replies and follow-ups. The initial column counts step zero of cold outreach. Acceptance alone cannot establish delivery.
- Classified inbound replies use receipt time. Automatic responses, delivery notices and unresolved messages are excluded. A positive reply requires interest or acceptance without an opt-out. A reply today can answer last month's email.
- Completed tasks use their final update and the matching revision's completion receipt. A member, MCP client, internal worker or unknown channel can finish work. Median seconds use the lower middle elapsed time for even samples, including time waiting. Missing or reversed timestamps do not contribute a duration.
- Scalar charges use the settlement date. Local ledger debits and paid Admetos receipts are counted once. Settled research uses the request date and micro-USD. Delegated requests are a subset. Keep these units separate and inspect pending holds in Wallet.

## Interpret direct replies

The workspace counts every accepted message in the selected dates. It excludes missing workspace contacts, invalid recipient identities and internal addresses. Each eligible message gets its own observation window, 14 days by default, from send time up to but excluding its deadline. A reply to a selected message can arrive after the date range. A send with an open window remains pending even if a response is already visible.

An attributable reply must point directly to a single valid Message-ID in the right inbox, agree with the recipient and any linked contact, pass the provider's verification rules and have a handled human classification. Reused identifiers, partial inbox coverage and uncertain matches can leave an outcome unresolved. Thread membership alone never proves a reply. Diagnostics can overlap. Interest and opt-out can both occur across separate replies to one message.

For 56 mature sends, 9 confirmed replies and 3 unknown outcomes, between 9 and 12 sends could have received a reply. Divide by 56 to obtain approximately 16.1% to 21.4%. This bounds what could have happened in the observed group. It requires no independence assumption about repeated recipients. Use the exact integers in `cohort.possible` for calculations. With zero mature messages there is no rate. Use the campaign view to evaluate a comparable future audience.

## Read as an agent

Request `sales_analytics` with `{}` for compact current and prior pairs. For investigation, pass for example

```json
{ "from": "2026-04-01", "to": "2026-04-07", "horizonDays": 7, "detail": true }
```

Dates must be real, complete, ordered and within 1 to 90 UTC dates through today. The reply window can independently span 1 to 90 days. The detail response adds diagnostics, work channels and spending breakdowns. Recipient names, addresses, content and individual actor identifiers stay out of these aggregates. A project-only grant cannot read a workspace report. The signed browser uses `GET /api/analytics` with its workspace marker. Verify the displayed workspace before exporting.

The report rechecks workspace access and reads a consistent PostgreSQL snapshot. It uses one five-second query budget. On timeout shorten the interval. Under `over_limit` the report retains exact activity totals but omits attribution above 100,000 accepted messages. Split by send date, keep the same horizon and add mature counts and confirmed counts separately. Never average daily rates. Check the snapshot times if any send is still maturing.

The [disposable PostgreSQL exercise](../../tests/analytics-volume.test.ts) covers 100,000 messages across 100 inboxes and campaigns, 10,000 inbound messages, exact coverage bounds and the first send over the limit. It also reconciles campaign and mailbox totals for the fixture. Run [the high-volume rehearsal](migration.md#measure-larger-workspaces) for three timed comparisons, the Activity query and a check of the first send above the limit. It never contacts mail providers.
