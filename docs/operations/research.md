# Research operations

## Who owns a decision

Admetos Accounts issues the workspace identity. Govern and the MCP gateway evaluate each tool, its effect and any approvals. Research talks to the Treg catalog and charges the Admetos wallet. Scalar owns the sales record, a stricter authorization ledger, the review and the decision to import. A project lease cannot grant permission to spend, send, or change another person's role.

A seller opens Sales desk, Research. A workspace admin can set limits and inspect history. Other members can read the remaining agent allowance. Use Settings, Research limits to edit it. The balance in the Scalar header belongs to legacy Scalar credits. Research uses the Admetos wallet. Actual wallet funds, permission checks, and the catalog price can all further restrict an operation.

## Configure and rehearse

1. Run `pnpm doctor`. Register the web client and callback with Accounts. Configure `ADMETOS_ISSUER`, `ADMETOS_CLIENT_ID`, `ADMETOS_CLIENT_SECRET` and `RESEARCH_URL`. Confirm the workspace installation grants the necessary scopes. Verify Research and Billing are reachable with the correct audiences.
2. Apply the reviewed additive database changes before serving the new endpoints. Keep a backup, test the restore and verify the existing database access policies. Confirm the research policy, request, decision and import tables and their unique indexes.
3. To enable review, set `SCALAR_RESEARCH_CACHE_KEY` to a dedicated secret containing 32 random bytes encoded as padded base64. Use the same key on every replica. Do not reuse a session, mailbox or webhook key. Leave it unset for receipt-only retention. Rotation makes earlier matches unreadable. Drain reviews before a planned rotation. Rotate immediately after suspected exposure.
4. Check the existing Admetos outbox job in Inngest. Its research steps clear up to 500 expired entries and read up to 12 due task receipts per invocation. Reads are grouped four at a time. A running job's next poll is claimed before network access. A timeout cannot initiate another paid call.
5. Begin with a single synthetic identity in a test organization. Confirm a refused call, a duplicate request, an approved call, an exact match, an ambiguous identity and an opt-out. Reconcile the local amount to the Admetos receipt and wallet charge. Keep agent spending at zero until approved.

## Set a budget

The API accepts integer micro-USD. One dollar is 1,000,000 micro-USD. The interface accepts decimal dollars to six places. A workspace limit may be unset, meaning the Admetos balance and policy still apply. The shared agent allowance starts at zero. Agent spending is included in the total. Each request can reserve up to $0.25. Existing reservations survive a reduction in limits.

For example, set a daily workspace limit of $2, an agent share of $0.60 and a per-call limit of $0.01. A $0.01 reservation that settles for $0.006 releases $0.004. A timeout holds the entire $0.01. All agents compete for the same $0.60. A per-agent or organizational wallet rule in Admetos can reject a request even when Scalar has room.

Daily accounting uses the authorization date in UTC. Unsettled promises carry over midnight. The local check reserves the entire proposed maximum. An admin changing a stale version must reopen the latest limits before saving again.

## Check the upstream contract

Run `node scripts/check-treg-contract.mjs` with Node 24 to inspect the public descriptions of the two people routes, two company routes and two work email routes. It reads six unauthenticated descriptions. It never calls a data provider. A listing can change, including a zero base price. Request the smallest useful row count and always set a hard cost ceiling. Live settlement requires the configured Admetos organization, provider access and wallet receipt.

Research wraps the provider response at `result.output`. For routed Treg reads, take only the normalized `output` inside that response. The provider body in `raw` and routing metadata are excluded. Older flat responses remain readable. A missing canonical match, an ambiguous owner or a contradictory employer cannot establish identity.

## Let an agent research one person

Use the `scalar-prospect` skill. Discover `scalar_sales_budget` and `scalar_sales_prospects` through Admetos. Direct Scalar MCP uses the same names without the `scalar_` prefix. Read the allowance once per batch. Submit only after the workspace is known and the maximum cost is authorized.

```json
{
  "name": "scalar_sales_prospects",
  "arguments": {
    "mode": "enrich",
    "domain": "example.test",
    "fullName": "Alex Green",
    "maxCostMicros": 2000,
    "requestKey": "campaign-41:row-17:enrich:v1"
  }
}
```

Pass this object to `admetos_call`. Use `mode` of `source` and `title` instead of `fullName` for role discovery. Never use private data as a request key. If the gateway returns `pending_approval`, retain the approval ID and use `admetos_approval`. Wait for the named approvers. Billing currently requires independent review including an admin. The requester cannot approve its own call.

A retry reuses the original workspace, principal, input, ceiling and request key. A different request using the same key fails. When the key is omitted, the same actor and operation reuse the day's receipt. A new key authorizes a new paid intent. Replayed responses can be receipt-only. Never retry an uncertain payment under a new key.

## Review or reconcile

Use Request history to show all entries, open holds or active reviews. Expand a request to copy its operation ID, task ID or receipts. A settled result with review enabled keeps only the filtered match fields in an authenticated encrypted envelope for six hours. Scalar stops serving the fields at expiry even when the deletion job is late. This expiry does not delete a contact an admin has deliberately saved.

Confirm the name and employer. Conflicting names or work addresses do not establish identity. A suppressed address or domain cannot be imported. An existing matching record opens in People. A different name or conflicting website requires manual identity review. The server derives contact fields from the sealed result and stores field provenance, an activity, the import receipt and, when enabled, a contact event in one transaction. Saving does not verify deliverability, grant consent or enroll anyone in a campaign.

| State | Action |
| --- | --- |
| Reserved | Wait for the request. Check the wallet before reconciling an abandoned reservation older than two minutes. |
| Running | The initial receipt can report zero. Keep the full amount reserved until the final receipt arrives. Recheck the task in Admetos. Escalate after 24 hours. |
| Check charge | Inspect the wallet and relevant provider receipt. An admin records a confirmed amount and case or receipt ID. |
| Released | An explicit refusal or confirmed free failure released the local hold. Resolve its cause before authorizing a fresh request. |
| Settled | Compare the charge and receipt. A manually reconciled record should have a corresponding decision entry. |

Manual reconciliation records evidence locally. It cannot refund, charge or change the Admetos wallet. When the actual charge exceeds the ceiling, leave the hold intact and escalate to billing. Stop new agent research by setting its daily share to zero. Set the workspace amount to zero to halt new human authorizations too. Preserve outstanding receipts through rollback.

## Run the isolated journey

Use sibling checkouts of Scalar, Admetos and optionally Marketer. Install the applications' locked dependencies, build Scalar, and provide PostgreSQL with pgvector. Leave application environment files out of the test checkouts. Run as an unprivileged user. Marketer needs its development virtual environment. The test supplies local clients, synthetic participants, an in-memory policy service, event signatures, test billing and the real Admetos Treg adapter with a local transport fixture. It cannot validate a production catalog account or its contractual rights.

```sh
pnpm exec next build --webpack
node scripts/admetos-lab/verify.mjs ../Admetos/platform ../Marketer
```

Omit the last path to skip Marketer. Set `SCALAR_PG_BIN` when the PostgreSQL bin directory differs from `pg_config --bindir`. For the browser leg, install Playwright in the test environment and set `SCALAR_LAB_CHROMIUM` to a local Chromium executable. Set `SCALAR_LAB_SCREENS` to a private output directory for screenshots. The browser accepts only the transient local app origin. The test discards the session and databases on completion.

Run `tests/research-ledger.test.ts` only with `SCALAR_LOCAL_FIXTURE=1` against a disposable, migrated PostgreSQL database for the full contention suite. The ordinary test runner skips database fixtures. Confirm that the deployment also has a shared rate limiter, a session connection for live refresh if needed, and a verified Admetos trace destination.
