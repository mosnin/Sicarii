# Serving application and migration evidence

26 December 2026. This comparison covers the [October production deployment](https://vercel.com/mosnins-projects/sicarii/2oa3J4Q1ZrLLRPpxnE2XZa36ofoP) and the 103 remote branch tips present at the time of the review. The candidate tip was [d34f6f4](https://github.com/mosnin/Sicarii/tree/d34f6f4). The same production deployment served the two tryscalar.xyz aliases at inspection.

## Public checks on 28 December 2026 at 23:38 UTC

The apex domain redirected to `www.tryscalar.xyz`. Vercel still identified the October deployment above. These checks used ordinary signed-out requests. They do not establish which features work behind login.

| Surface | www.tryscalar.xyz | Isolated sales preview at [616fb63](https://github.com/mosnin/Sicarii/commit/616fb63e1e7637413bb830fc26c22155bc1fb1ad) |
| --- | --- | --- |
| Home and sign-in | Both 200 | Both 200 |
| Sales | 307 to sign-in | 307 to sign-in |
| Health | 429, inconclusive | 200 with `ok: false`, 3 of 35 legacy checks configured |
| MCP at `/api/mcp/mcp` | 401 without a grant | 401 without a grant |
| Admetos app manifest | 404 | 200 with 176 tools |
| Agent skill directory | 404 | 200 with 18 skills |

The production Accounts registration check found no active or disabled entry with software ID `scalar`, `scalar-preview`, `scalar-sales-preview` or `sicarii`. Register the approved callback and grants through Accounts before enabling the installation. A listing on another branch or a deployment with a public manifest supplies neither a client nor a grant.

The public [operator reference](https://docs.admetos.si/scalar) is published separately. [Docs change 136](https://github.com/mosnin/zeroindex-theme/pull/136) shipped 47 guides, 176 tool definitions and 18 downloadable skills. The preview and the public site each passed 294 URL and content checks against the reviewed build. Consult [feature availability](https://docs.admetos.si/scalar/availability) before relying on a guide for a particular installation.

## What the source evidence establishes

Vercel returned 485 of 1,746 entries. Of those returned, 254 were under the deployment's source prefix, including 203 tests and just one file under the application source directory. The source identifiers were compared against the raw file content identifiers at identical relative paths on every one of 487 commits reachable from the remote tips. The comparison covered 507 distinct historical contents at those paths. It excluded local scratch work and did not copy credentials or customer rows.

| Comparison | Count |
| --- | ---: |
| Visible source entries | 254 |
| Matched on at least one reachable revision | 53 |
| Visible test files matched on at least one revision | 24 |
| Same path at the best matching branch | 72 |
| Same path and matching content identifier on that branch | 53 |
| Matched on [main](https://github.com/mosnin/Sicarii/tree/2e2b421746d01d1c4ada6f3beee65a6ee8681e10) | 37 |
| Matched on the candidate at that time | 34 |

[The best matching branch](https://github.com/mosnin/Sicarii/tree/5a5fcf71b5cbc5c983a57c53a48e5be0d9f07709) accounts for every match found. Neither the visible Prisma schema nor the package manifest matched any reachable commit at the same path. Partial file excerpts help identify behavior to test. The listing heavily favors tests. It cannot establish a fraction of working features or prove an omitted feature absent. The deploy metadata did not establish a Git revision.

## Customer workflows to preserve

| Serving evidence | Candidate location | Acceptance check |
| --- | --- | --- |
| AI SDR and agent runtime | /sales, /agent, /autopilot | Map identities, strategy, reservations, approvals, memory and unfinished work. A predecessor job must not run beside its replacement. |
| CRM contacts, companies, typed values, saved views and CSV preview | /crm, [/crm/views](../operations/records.md) | Compare definitions, archived options, per-value revisions, private owners, view visibility, filter logic, sorting, export and preview counts. Test conflicting edits and removed members. |
| CRM research tables | /crm/research and /sales?view=research | Map row and column identities, historical evaluations and provenance. Never attach a same-name person using only a name. |
| Knowledge, decisions and grounding | /sales?view=sources, /context | Compare source owners, approval and expiry. Check withdrawals and the drafts that cited them. |
| Mailboxes and campaigns | /settings?tab=inboxes, /campaigns | Preserve message and thread IDs, DNS state, warmup history, sync cursors, stop rules and pending sends. Reconcile every unknown provider effect. |
| Analytics and credit usage | /numbers, /settings?tab=wallet | Compare ledger balances, usage, periods, cohort denominators, pipeline currency, revenue corrections and reopened deals. |
| Workspace switching | /workspaces and Admetos Accounts | Reconcile workspace ownership, actor identity and roles. Check a stale tab, revoked agent, removed member and separate billing account. |

## How the republished CRM is checked

The candidate preserves the grouped list and adds [typed fields and views](record-table.md). Field definitions, field revisions, current cells, past changes, private or workspace views and retry receipts use six new tables. The signed lab covers an agent write read by a human, revision conflicts, an approval-gated view removal and a stale workspace. These are new compatibility checks against the observed behavior. Mapping existing values requires the deployed type conventions, private owner identity and actual schema. Never assume a reconstructed schema can be applied to the live database.

The [workbook implementation](../operations/workbooks.md) restores a dedicated `/crm/research` experience. Definitions and revisions, runs and row provenance have separate tables. Calculations can use CRM cells, temporary inputs, formulas and identity-checked, expiring Treg results. A shared revision can allocate bounded project checks. No bulk conversion of earlier research tables has been attempted. Historical IDs, custom formulas, operation costs and receipt retention must be reconciled before a cutover. Never replay a paid action to manufacture a historical receipt.

## Promotion boundary

The [recovery drill](../operations/migration.md) uses the known GitHub baseline and exercises two independent restores. It leaves the serving release untouched. Obtain an attributable source export and a separately authorized backup restore. Compare row counts, distinct business keys and per-workspace exceptions. Rehearse a forward migration on an isolated restore, including historical typed fields, identity links, outstanding holds and permissions. Verify recovery with workers paused, then run a controlled pilot and check the real organization in Accounts, Research, Billing, Events, MCP and the telemetry receiver. Keep writes on one authoritative system during a cutover. Preserve existing records and aliases until the [release gates](README.md#release-gates) hold.
