# CRM table behavior

The CRM grouped lists remain the default. Open Views to compare, filter, edit and export a set of contacts or companies. Reference for keyboard, sticky edges, sizing and motion is Product Pro [table behaviors](https://github.com/mosnin/product-pro/tree/ff9daea449bf6222bc8fed14958ffe89ae942582/references/skills/table-behaviors). Scalar supplies the workspace controls, typography, surface tokens, focus treatment and component library.

| Behavior | Decision |
| --- | --- |
| Column geometry | Fixed widths, 96 to 480 CSS pixels. Name starts at 210, single dates and numbers near 150. Spare room goes to the first column. Drag a divider, use the keyboard or double-click to fit. Remember only widths and page size per workspace and actor. |
| Sticky edges | Opaque header, page selection and the first record column stay in view. Keep a usable scroll area on narrow phones by releasing the first record column. Edges gain contrast only after scrolling. |
| Sort | PostgreSQL orders by stable ID until a header selects ascending, descending, then none. Show one arrow with one sorted column. Keep blank values last and use ID to resolve ties. Respect reduced motion. |
| Scope | A saved view holds search, tags, filters, sort, column order and density. Show stale definitions before rerunning or changing that view. Keep raw customer search terms out of URLs. |
| Pagination | Use the server cursor. The page can be cut short at a byte limit. A changed boundary requires a restart. Report the visible range without estimating a total. |
| Selection | Check one row or a shift range. The header selects the visible page and shows mixed selection. Escape clears. Bulk edits and CSV cover just those records. |
| Navigation | The name or record link opens the original detail. Selecting text, copying and editing a cell never navigate. Arrow keys, Home, End and page keys move between cells. Enter follows the link or opens the cell editor. |
| Values | Show exact numbers right aligned with tabular digits. Distinguish an empty string, false, zero, a cleared value and an archived option. Full values are accessible even when clipped. |
| Edits | Custom cells open a side panel with original values and source. Changes pin both visible revisions and wait for explicit submission. No row expansion. Bulk failures leave every cell intact. |
| Density | Compact 32 px rows or comfortable 48 px rows. Keep hit areas usable on touch. |
| Refresh | Retain rows and widths through a background refresh. Never silently replace the draft in an open editor. Check access and scope again on every read and mutation. |
| Loading and recovery | Skeletons use the same columns. Show empty and error states next to an action to reset, retry or reload. Announce sort, selections, progress and failures. |


## Synthetic scale check

The [Postgres exercise](../../tests/records-scale.test.ts) creates 100,000 contacts in one workspace and 2,000 decoys in a different tenant. Every in-scope contact has a number from 0 through 1,999. Each rank has 50 ties. The exercise reads eight 50-row pages three times for each query. It checks scope, stable ordering and complete page boundaries. Each scenario has only 24 elapsed observations. Times include local authorization, SQL and result decoding. They exclude network conditions, browser rendering and provider calls.

| Query on 27 December 2026 | Median ms | p95 ms | Maximum ms |
| --- | ---: | ---: | ---: |
| Unfiltered numeric sort with one outer join | 231.0 | 331.1 | 435.4 |
| Split numeric sort, first repeat | 14.5 | 34.9 | 267.7 |
| Split numeric sort, second repeat | 7.7 | 10.6 | 10.8 |
| Default ID order, second repeat | 10.4 | 18.7 | 29.5 |
| Search and tag, second repeat | 13.7 | 30.9 | 35.0 |
| Filtered numeric order, second repeat | 8.1 | 10.8 | 10.9 |

Postgres can seek the numeric index before joining the ranked rows. A second query supplies blank rows only for a page that still has room. Both use the same authorized database snapshot. Ordering is numeric in the selected direction, followed by ascending ID. A separate [reference check](../../tests/records-postgres.test.ts) compares 947 synthetic rows with an integer oracle scaled by 10 to the power of 12, including unfilled and cleared values, negative numbers, tied extremes and changing page sizes. It tests ascending and descending orders, with and without a filter.

The second repeat previewed 200 changes in 38 ms and applied them in 52 ms. For one cell at a fixed revision, 32 requests with distinct keys competed. One committed and 31 conflicted. The set finished in 207 ms. These are local observations. The first repeat still included a 267.7 ms page. Do not promise production latency from these small samples. Remeasure under competing load with real cardinalities, permissions, sparse fields, skewed tenants and a restored data distribution.

To reproduce, use a dedicated empty disposable local database on the port and user named in the test, apply the candidate schema including target constraints, and set both `SCALAR_LOCAL_FIXTURE=1` and `SCALAR_MEASURE_RECORDS=1`. Run `pnpm exec vitest run tests/records-scale.test.ts --reporter=verbose --silent=false`. The current test measures the split implementation only.

## Combined workspace rehearsal

On 27 December 2026, the [Admetos workspace gateway](https://github.com/mosnin/Admetos/tree/39252426c1881945c1633698cd5ed86b23a5adaa) was tested with the [Scalar launch change](https://github.com/mosnin/Admetos/pull/101) in one local tree. The standard and supervised discovery paths shared the signed synthetic organization. A pair of authorized reads reused a single description. Four invalid requests stopped locally.

The browser paged through the CRM, resized a column, navigated by keyboard, sorted and filtered an exact decimal, restored a historical value, applied a reviewed CSV change, exported the filtered record and reviewed a changed field in a workspace view. A second member could use that view without seeing admin controls. The full lab included 830 spans over 105 operations. The local collector accepted 672 batches and rejected none. Browser requests outside the lab were blocked. These counts are from one run and depend on browser timing. No outside recipient, paid provider or production tenant was used.
