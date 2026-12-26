# Admetos wallets in Scalar

A seller opens **Settings > Wallet** in the selected organization. The header reports available Scalar credits. The wallet shows the exact dollar balance and reservations. A workspace admin can inspect the history of Scalar charges by status, expand a row, copy a receipt and retry an unresolved settlement. Members can read the balance. Payment actions and the workspace statement require an admin.

## Know which number you are using

| Number | Meaning |
| --- | --- |
| 1 USD | 1,000,000 integer microdollars |
| 1 Admetos credit | 1,000 microdollars |
| 1 Scalar credit | 10,000 microdollars |
| Available | Balance less open reservations, rounded down only for the whole-credit display |
| Research limit | Separate workspace, agent and request limits in microdollars. A limit never adds money. |
| Autopilot headroom | Approved allocation less confirmed use and active holds, in Scalar credits |

For example, a shared wallet with 2,177,700 microdollars available can spend 217 whole Scalar credits. The 7,700 microdollar remainder stays in Admetos. Treg calls go through Admetos Research. The [research receipt](research.md) accounts for their cost. Scalar never captures those calls a second time. A local wallet can coexist with Research during migration. Subscription entitlements and domain purchase approvals remain separate.

An agent should start with `get_balance`, then call `get_usage` for the price schedule if needed. Request `get_balance` with `recent` between 1 and 50 for the caller's own Scalar charges, using the returned `next` value as `before`. Keep that request inside the same workspace and actor. Use `sales_budget` and a fresh quote for Treg. A paid policy decision can still be denied by a narrower budget or an inactive installation.

## Prepare an installation

1. Apply the [schema procedure](rate-limits.md) on a restored copy. Validate the wallet transfer, purchases, meters, reserved credits and plan allocations before promoting the release. No balance moves when the tables are created.
2. Register the Scalar manifest in Admetos. Use the verified Accounts issuer, confidential Scalar client and the canonical HTTPS Billing origin in `ADMETOS_BILLING_URL`. Billing tokens are org-bound for `urn:admetos:billing`. Require `wallet:read` and `wallet:charge`. Recheck grants on the target installation. A passing environment check only confirms configuration.
3. Run the [isolated exercise](../../scripts/admetos-lab/README.md). Verify signed login, multi-reviewer authorization, idempotent import, two approved searches, one capture, one release, disabled access and an empty hold balance. Use no production payments.
4. Register the Inngest functions from this build. Verify the meter sweep, event drain and provider schedules independently. Alert on old reservations, unresolved settlements and missing scheduler runs. Monitor the `scalar.wallet.*` operations in [Admetos](telemetry.md).
5. Set `SCALAR_SHARED_WALLETS=1` to create new organization workspaces on the shared ledger with zero local funds. The flag has no effect on an existing installation. Missing configuration on a shared workspace blocks paid execution. Read-only CRM work remains available during a billing outage.

## Transfer one existing workspace

An operator must first reconcile the existing credit history and any promotional balance. Review both sides with finance. The self-service transfer is limited to a free plan without a Stripe customer, pending purchase or active reservation. Resolve paid accounts and in-flight checkouts separately. Never delete a payment record to enable a transfer.

1. Match issuer, organization ID and Scalar workspace ID exactly. Verify the balance in whole Scalar credits. In Admetos Billing, authorize Scalar's import for the review window. Set the server-only `SCALAR_WALLET_IMPORTS` to a JSON array with a single entry for each approved workspace. This example is deliberately expired.

```json
[{"issuer":"https://accounts.example","orgId":"org_example","userId":"workspace-example","credits":200,"validUntil":"2020-01-01T00:00:00Z"}]
```

2. An admin selects **Freeze balance**. Scalar checks the shared wallet, locks the account and checks the exact amount again. Local grants, checkouts, paid providers and refills stop. Until the first import attempt, **Cancel freeze** restores local operation.
3. Select **Transfer to Admetos**, compare the amount and type the confirmation. Scalar records the attempt before contacting the ledger. A positive import uses the same legacy wallet ID and operation key on every retry. Zero balances require a verified wallet read only.
4. Match the import receipt and balance in Admetos with the Scalar transfer. Remove the temporary import authorization from both systems. The prior local amount is retained for audit and cannot be spent. The current display includes any other funds in the organization.

If a response is lost, keep the workspace frozen. Inspect the original import in Billing. Reauthorize the same tuple and retry only the original transfer when necessary. Never start a fresh import, activate an old application build that ignores the wallet state, or switch the account back to local. Use a forward repair and finance review for any discrepancy.

## Reconcile a charge

| Observation | Action |
| --- | --- |
| Reserving or reserved | Wait for the provider or the hold deadline. The local or shared balance already excludes reserved funds. |
| Declined | Inspect the budget or grant. Do not buy credits to resolve a policy denial. |
| Unconfirmed | The provider did not start. The hold response was ambiguous. Check the remote balance after expiry. |
| Settling or releasing | Wait for recovery. It repeats only the same capture or release. A timeout can follow a successful commit. |
| Needs review | After 12 failed checks, inspect the hold and ledger in Billing. **Recheck receipt** repeats settlement only. A conflict needs a platform operator. |
| Paid | Compare the hold, quantity, unit price and ledger ID. A final partial capture returns all unused headroom. |
| Released or never started | No Scalar charge. Inspect the business record before any new attempt. |

A missed research slot advances to the next interval. A campaign draft may retry a verified release. A plan cannot roll its allocation window while a hold remains. For any ambiguous result, preserve the task and payment identifiers. Do not paste funding instructions, signed payments, customer details, model inputs or credentials into incident notes.

On a shared wallet, **Request instructions** requests a quote only. An authorized x402 client must pay the exact resource from the verified Admetos challenge. Check the balance afterwards. Scalar rejects payment material for shared funding and cannot sell a local plan to this workspace. The release exercise does not settle real funds.
