# Measure campaign outcomes

Use **Numbers > Activity** for calendar activity and workspace credits. Use **Numbers > Campaign outcomes** for replies attributable to initial campaign mail. A campaign opens its own report. Keep the sender selection if an inbox is under review. The two views answer different questions.

## Start with a question

1. Set the campaign, optional inbox and inclusive UTC send dates. Choose up to 366 days ending today or earlier. The default is the last 90 days. Select a 1 to 90 day observation period, 14 by default.
2. Choose direct replies, interest or opt-outs. Compare counts for all three before changing a message. A request to stop counts as a reply. Increased replies alone can mean the campaign got worse.
3. Choose recipients or companies. In company mode only the earliest selected send to each company counts. The current linked CRM company takes precedence. The fallback uses the address domain. Shared email providers can collapse unrelated people. Changes in CRM links, enrollment data, inbox connections or classifications can change a later reading.
4. Check **Full period**, **Still waiting** and **Unresolved**. Open **Selection and match checks** to see how the initial population changed. **Export CSV** includes counts by send week starting Monday UTC and the report timestamp. Weeks at the edges can be partial.
5. Inspect **Inbox health** before drawing a conclusion. A healthy connection now cannot fill an earlier gap. The report refreshes on workspace changes when the live stream is available. Use **Refresh** after a repair.

### Read an example

Of 60 eligible first sends, 56 have had 14 full days. Eight have confirmed replies and three are unresolved. The observed reply rate is between 8/56 and 11/56, or 14.3% to 19.6%. The four still in progress contribute to neither limit. A ninth confirmed reply from a previously negative case changes that range to 16.1% to 21.4%. The signed lab reproduces this example with synthetic data.

## What counts

| Check | Rule |
| --- | --- |
| Initial send | The provider accepted a step zero cold email on this campaign. The workspace, contact and enrollment agree. Pending, ambiguous deliveries, manual messages and follow-ups do not qualify. Acceptance says nothing about placement in the recipient's inbox. |
| Repeats | First accepted initial send per campaign contact, even if an earlier send falls outside the filter. Then one per normalized address within the selection. Resolve equal timestamps by record ID. Exclude invalid addresses and current connected inbox addresses. External test contacts require manual exclusion when designing a cohort. |
| Timing | Count inbound messages received from the send instant up to, excluding, the deadline. A full period is required even for early replies. A later direct reply within the next 30 days can appear as late without changing the selected rate. |
| Match | Require a single supported Message-ID unique in the same sending inbox, an exact In-Reply-To, matching normalized sender, no conflicting contact, a handled classification, and the same workspace. Require sender verification for AgentMail. Reject explicit verification failures on every provider. A conversation thread alone is insufficient. |
| Classifications | A recognized human intent counts as a direct reply. Interest counts an interested or accepted-offer reply without an opt-out on that message. An opt-out includes a confirmed rule or unsubscribe intent. A recipient can meet more than one endpoint across replies. Automation, forms, out-of-office and bounce notices provide diagnostics. |
| Unknown | An incomplete read window, absent or ambiguous sending ID, uncertain direct match, or unattributable same-address inbound mail without a usable reply header can leave an outcome unresolved. An exact confirmed positive for the chosen endpoint still counts once. A valid reference to another message does not credit this one. |

Each diagnostic counts the sends affected. Do not add them together. A subject with an automated response may also have a later human response. Suppressions apply outside this model, including to unmatched requests. Review [inbox operation](mailboxes.md) and the [query](../../src/lib/sales/outcomes/evidence.ts).

## Scenario planning

Enter separate eligible recipients or companies and a target count. Use an opt-out threshold when evaluating risk. Confirm the audience, sender, test exclusion, non-overlap and follow-up conditions. The calculator uses the current report locally and clears or invalidates old results when inputs or outcome counts change. It never creates a list, authorizes outreach, spends credits or dispatches mail.

| Quantity | Interpretation |
| --- | --- |
| Observed range | Let n be mature subjects, w confirmed positives and u unresolved. The endpoints are w/n and (w+u)/n. No rate is asserted when n is zero or all outcomes are unresolved. |
| Estimated rate | For k positives, the Jeffreys posterior mean is (k+0.5)/(n+1). Compute at k=w and k=w+u to bracket every assignment of the missing outcomes. |
| 95% confidence sequence | Invert the beta mixture likelihood ratio at threshold 20. For a candidate rate p use B(k+0.5,n-k+0.5) / (B(0.5,0.5) p^k (1-p)^(n-k)). Use the outer endpoints across completions. This is a repeated-look guarantee only for a fixed, prospective stream of independent Bernoulli outcomes with a common rate. |
| Predicted count | For m future first sends use a beta-binomial distribution with m trials and posterior parameters k+0.5 and n-k+0.5. Report the 5th and 95th percentiles, median, mean and probability of reaching the chosen count. Extremes cover uncertainty in the missing assignments. This is conditional on the model. |

A report with no full inbox coverage for any mature subject can show known direct matches, but gives no projection. Fixed-window retrospective searches, selecting the best campaign, related companies, changing policy, changing season or informative delays can invalidate the statistical interpretation. Do not use the confidence sequence on sliding windows for automatic decisions. The calculation has no randomized counterfactual and cannot establish lift, revenue impact or permission to send. See [the implementation](../../src/lib/sales/outcomes/distribution.ts) and [exact arithmetic checks](../../scripts/outcomes-oracle.py).

## Agent path

Use the [outcomes skill](../../plugins/scalar/skills/scalar-outcomes/SKILL.md). Select the workspace in Accounts. Discover `scalar_sales_campaign_outcomes` via Admetos or `sales_campaign_outcomes` directly. The same workspace check and report apply to both clients. A project key alone cannot read workspace outcomes.

```json
{
  "campaignId": "replace_with_campaign_id",
  "from": "2026-10-01",
  "through": "2026-11-30",
  "horizonDays": 14,
  "unit": "company",
  "endpoint": "interested"
}
```

Use `detail: true` only to reconcile counts. Return the filter, timestamp, mature denominator, pending and unresolved counts with the result. Only after verifying comparability, add `"scenario": {"planned": 200, "goal": 20, "comparable": true}`. Plans support up to 50,000 trials. Do not send messages, names or addresses to the reporting API. A compact call omits weekly detail. The browser reads `POST /api/numbers/outcomes` with a workspace marker.

The database read holds a scoped, repeatable snapshot. The report rejects selections above 100,000 accepted initial sends and cancels a slow aggregate after 5.5 seconds. On a size or time error narrow the selection. Do not silently sum subreports because recipients and companies can overlap.

## Credits and activity

Activity counts events in the selected calendar period. Received replies can relate to older sends. Campaign totals depend on current enrollments. Inbox filters apply to mail. Workspace credit usage includes negative product charges in the local ledger and settled Admetos product meters with matching organization, issuer, hold, ledger and ceiling. The local meter itself is omitted to prevent double counting. Refills and separate Research spend stay out of this view. Reconcile paid lookups in [Research](research.md) and balances in [Shared wallets](shared-wallet.md).
