# Research workbooks

Use **CRM > Views** to select people or companies, then choose **Use in workbook**. Or open **CRM > Workbooks** and choose records later. Start with a template or build a custom workbook. One calculation accepts up to 50 distinct records, 24 columns and eight custom field references.

## Decide what to save

| Object | Contents | Access |
| --- | --- | --- |
| Definition | Labels, keys, types, formulas, field references, evidence rules and lookup allocation | The creator can maintain a private definition. A workspace admin maintains shared ones. |
| Working rows | Exact CRM IDs, temporary inputs and optional research operation IDs | Enter locally or import a file. Download the input template before leaving if you need to continue later. |
| Run | Actor, time, revision, row references, observed revisions, issues and receipts | A recorded calculation preserves provenance. It excludes copied source values and row inputs. Reopening records reads current data. |
| Applied change | An explicit CRM write and field history | A human workspace admin reviews exact changes. No agent tool can apply a workbook. |
| Queued check | A project task for missing evidence and an optional dependent review | Queueing allocates a maximum against the workbook revision. Execution needs a separate authorized lease. |

Keep personal data out of names, constants and labels. A definition is retained in revision history. To change visibility or record kind, make a separate definition. Archiving stops new calculations and unfunded checks. Restore or reuse a revision only after checking field definitions and any new allowance. An edit invalidates previously reviewed writes.

## Calculate and compare

1. Choose **Weighted value**. Enter an amount of `104.04` and a probability of `0.25`. **Calculate** should return `26.01`. A probability of `25` is invalid. A negative amount can represent a credit.
2. To save this result in the CRM, edit the expected value column and choose a numeric custom field under **Propose changes to**. The destination must have the same type, be unique and be independent of all source fields.
3. Inspect issues and drill into each record. Empty inputs stay blank. A blank destination proposal skips that update. Any error blocks the entire CRM write. Capture the run if you need an audit entry without a CRM change.
4. **Review updates** compares the prior and proposed values. Check the full selection, including filtered rows. Confirm and apply once. If the source, field definition, target, evidence or workbook changed, preview again. See [CRM history](records.md) for reconciliation.
5. Use **Display** to change the layout, sort or hide columns. Export includes only visible rows and columns in their current order. Filtering or hiding has no effect on the full calculation or update.

A file must use UTF-8, at most 512 KiB and one distinct header per column. Use `id` for the CRM UUID and input keys for values. Include `receipt` only for an evidence workbook and supply the **Scalar operation ID**, not an external provider receipt number. Use `true` or `false` for boolean values. Input import replaces the working selection. Exported results include issue columns and are unsuitable as an input template. Text that could run as a spreadsheet formula is escaped with a leading apostrophe.

## Read the numbers

- **Positive reply rates** takes successes and delivered messages for the same deduplicated population and observation window. Enter whole counts. Include late bounces and classification corrections consistently. With zero observations the estimated rate of 0.5 represents only the prior. The observed rate and interval remain unavailable.
- **Estimated rate** uses the posterior mean `(successes + 0.5) / (trials + 1)` under a Jeffreys beta prior. **95% lower bound** uses the lower endpoint of a two-sided Wilson interval with `z = 1.96`. These estimates assume comparable independent trials. Repeated messages to one buyer violate this assumption. Use account-level counts or an appropriate experiment.
- **Elapsed time** uses the second calendar date minus the first. Negative durations expose reversed order. Dates use YYYY-MM-DD. Timestamps require a zone.
- Numbers use decimal strings with up to 20 whole and 12 fractional digits. Numeric operators round once to the nearest representable unit with ties to even. The lower bound rounds down. The [calculator](../../src/lib/sales/workbook/math.ts) uses integer arithmetic throughout. The [independent reference](../../scripts/workbook-oracle.py) uses 180-digit decimal precision.
- Do not infer a causal campaign effect from a workbook comparison. A fixed interval loses its usual interpretation if repeatedly inspected for a stopping decision.

## Plan a Treg check

Use **Contact verification** or **Company qualification**. Select **Find evidence** first. It checks recent matching receipts at no cost. Each lookup column controls freshness between one minute and six hours, subject to actual receipt expiry. The discovery pass inspects at most 32 recent accessible operations. A missing discovery result does not prove a paid call never ran. Check request history and pin a specific operation where necessary.

Use a full name and matching employer domain. An exact work address distinguishes profiles. A missing address requires a linked employer and an explicit work-address column. A suppressed, ambiguous, archived or mismatched record cannot be resolved by guessing. A verified result confers no outreach permission.

A workspace admin can set a shared revision limit of up to $12.50. Start with zero. Under **Plan lookups**, select a project and a ceiling of at most $0.25 per lookup, subject to any lower workspace limit. Review each proposed and skipped row. One check can cover multiple requested fields on a row. The same revision cannot assign one record twice, even to different projects. A queued maximum remains allocated when a task is held or cancelled.

The plan shows how many maximum-price calls fit the current agent allowance. A queued batch can span days. The count ignores provider availability and the live wallet. A worker must recheck the lease, current workspace authority, policy, CRM identity, suppression and Admetos wallet before execution. After settlement only fresh, matching evidence can release the review task. If a response is uncertain, reconcile the original receipt before authorizing more work.

## Agent path

Read [the focused skill](../../plugins/scalar/skills/scalar-workbooks/SKILL.md) and discover the installed schema through Admetos MCP. Pin the workbook revision, ask for only the output keys needed, and reuse a stable request key for the same write. A project-only key cannot browse CRM or authorize spend. For a paid lookup see [verified tasks](projects.md#require-a-treg-receipt) and [research operations](research.md).

## Checks

Run `SCALAR_WORKBOOK_ORACLE=1 pnpm exec vitest run tests/workbook-formula.test.ts tests/workbook-exchange.test.ts` with Python 3 available. Run the [database checks](../../tests/workbook-postgres.test.ts) against disposable PostgreSQL only. The [signed lab](../../scripts/admetos-lab/workbook.mjs) and [browser checks](../../scripts/admetos-lab/workbook-browser.mjs) use synthetic records and an isolated wallet.
