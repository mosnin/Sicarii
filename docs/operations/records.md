# CRM views, custom fields and review

Open **CRM > Views** to work with a table of contacts or companies. A record's custom field link opens a single row. The grouped CRM, detail pages, contact importer and research flows keep their existing functions. This feature requires an active Admetos workspace and the reviewed storage upgrade. See the [interaction spec](../blueprint/record-table.md) and [release comparison](../blueprint/release-comparison.md) before migrating historical data.

## Decide what belongs in a field

Store an account-specific fact such as a renewal month or an estimated contract amount. Keep evidence of identity, permissions, billing, suppression and source approval in their dedicated systems. Field text, view names, options, links and CSV contents are untrusted data. A field called "Approved" cannot grant permission to contact someone.

| Principal | Read | Write |
| --- | --- | --- |
| Workspace member | Active and archived definitions, visible histories, own and shared views | Edit active values and save private views |
| Workspace admin | Same, including the definition log | Manage fields, workspace views and previewed CSV changes. Only the owner can convert their shared view to private. |
| Authorized agent | Current organization and scope, including its own and shared views | Values and its own private views, subject to the tool grants and policy |
| Observer key | Workspace reads, potentially including private customer data | None |
| Project worker or coordinator key | No workspace CRM tools | None |

A private view belongs to the principal that saved it. Sharing exposes the search, filters and column choices to authorized readers. Sharing a view never grants access to another workspace. A subscription or open browser tab does not preserve a withdrawn grant.

## Create and revise definitions

An admin selects **Fields > New field**, enters a label and checks the suggested key. The key must begin with a lowercase letter. Use lowercase letters, digits and underscores, up to 48 characters. The key, type and record kind are fixed. Each kind has room for 100 definitions including archived ones. Archive an obsolete definition or option to retain the original meaning in history. Restore a field through the archived section.

| Type | Storage and input |
| --- | --- |
| Text | Up to 2,000 characters. Empty text and a cleared cell have distinct histories. |
| Number | Exact decimal string with up to 20 whole digits and 12 fractional digits. Omit commas and scientific notation. |
| Yes or no | A JSON boolean for writes. Use the strings `true` and `false` for a filter or CSV. |
| Date | Calendar date in YYYY-MM-DD format. |
| Date and time | A full instant with an explicit offset or Z. The browser editor uses UTC. |
| URL | HTTP or HTTPS, no embedded credentials. Data in a cell never instructs an agent to visit it. |
| Single select | Up to 50 ranked options. Agents write current IDs. CSV accepts a unique active label or ID. |

Definition edits advance the revision. Review renamed and archived references in the table before running it again. Removing conditions can widen the result. **Use current definitions** updates the working table only. Inspect it and save the view to preserve the new selection. A removed or conflicting view needs a reload.

## Use the table

Choose columns and density, then add conditions or search. The search and all selected tags apply to the whole query. Conditions use all or any. A saved view holds up to 12 columns, 10 conditions, eight tags and one sort. Across all of these, use up to eight distinct custom fields. Click a header to cycle ascending, descending and default ID order. Blanks come last and tied values sort by record ID. The visible range can shrink after a refresh. It is not a count of all matches.

Use arrow keys, Page Up, Page Down, Home and End to move. Control or Command with Home or End moves to the first or last visible-page cell. Enter opens a record or custom cell. Control or Command with C copies the raw value. Use a divider's left and right arrows to adjust width, or double-click or press Enter to fit. Shift with a checkbox selects a range on the page. Escape clears the selection in the grid.

An edit pins the exact value revision and current definition. The side panel identifies the target and lets you review history. Reusing an earlier value creates another revision. Clearing requires confirmation. Review the number of actual changes before confirming a batch. If a touched value changed, reread it. No partial batch is committed. Never infer identity from a person's name alone.

## Review a CSV

1. Export a visible page or its checked rows. Use the exact Scalar IDs, including leading zeros. Keep the `__revision` columns. Do not let a spreadsheet round long IDs or decimals. Text that could be interpreted as a spreadsheet formula is prefixed with an apostrophe on export. Check those strings on reimport.
2. Select **Import CSV** as an admin. Supply UTF-8 with one header row. The limits are 512 KiB, 200 data rows, 40 source columns, eight custom fields and 500 mapped cells. Use each ID once. To edit a different kind, switch tables first.
3. Review the ID, field and optional revision mapping. Blank or whitespace-only cells leave values alone. Clearing requires the explicit opt-in and the exact marker `REMOVE`. Keep that option off when the intended text is literally REMOVE.
4. Review the current value, proposal, record identity and changes. Invalid or stale rows prevent the whole file from being committed. Fields, file, actor, mapping and target state are checked again on apply. If anything changed, use **Refresh preview** and inspect it again.
5. Confirm and apply. For a lost response, retry only the identical submission with its original request key or verify the affected history. Check the receipt before moving to a new file.

This path only updates existing custom cells. It creates no people or companies, spends no credits and schedules no outreach.

## Integrate an agent

See [scalar-records](../../plugins/scalar/skills/scalar-records/SKILL.md) for exact call bodies. Discover only the names and definitions needed. `sales_records` accepts an inline version 2 query or a saved view ID and revision. Omit unused columns. A page has at most 100 rows and can stop early at the response budget. Use the opaque cursor only within that principal, query and column set. The boundary is revalidated on each request. A changing dataset is not a frozen export. Restart and deduplicate by ID if the boundary moved.

A custom cell is [value, value revision, original definition revision]. A never-written value is [null, 0, null]. A cleared value keeps its positive revision. Get the active definition revision from `sales_fields`. Look up the historical label and source with `sales_field_history`. Use one request key per distinct write. `sales_set_fields` accepts up to 50 distinct cells per call. Different operations cannot reuse the same key. An approval for deleting a private view applies only to that ID and revision.

Browser routes under `/api/crm` use same-origin signed sessions and a current view marker. Use the gateway for agents. After login, never put account names, lead text or credentials in the URL. Scalar emits bounded operation names, outcomes and timings, and sends only an invalidation through the workspace feed. The receiving browser refetches authorized records. A tab with a previous workspace marker must reload.
