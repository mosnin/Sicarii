# Verify a Scalar installation

Use three kinds of evidence. Configuration checks show whether the deployment has the expected settings. A workspace snapshot shows what Scalar has actually recorded. A live Events check asks the bus which subscriptions it currently serves. A green result in one category does not establish the other two.

## Deployment profiles

Use the Node and pnpm versions supported by this repository. With a deployment's own environment loaded in a private shell, run one check.

```sh
pnpm run doctor --profile=workspace
pnpm --silent run doctor --profile=gateway --json
node --no-warnings scripts/doctor.mjs --profile=platform --json
```

Each command is read-only and requires no service calls. Process variables take priority over `.env.local`. The result contains variable names and instructions. Keep environment values out of logs and tickets. Exit code 0 means the selected configuration is complete. Code 1 means settings need work. Code 2 means the profile or arguments are invalid.

| Profile | Also needs | What to verify after configuration |
| --- | --- | --- |
| `workspace` | None | The approved site origin equals the app manifest. The database uses TLS. Shared rate limits apply across replicas. Sign in through Accounts, change workspaces, then revoke access to a test workspace. |
| `gateway` | Workspace | The installed app has the correct grants. Verify the signed job runner, event publications, subscriptions, recovery access and a read through team MCP. |
| `direct` | Gateway | Consent and MCP signing material are independent. Complete authorization, expire the grant and check refusal. |
| `billing` | Gateway | New organizations use shared wallets. Verify an allocation, hold, capture, release and reconciliation. Rehearse any [existing balance transfer](shared-wallet.md) separately. |
| `research` | Billing | Use [Treg with a capped test allowance](research.md). Confirm a receipt, identity review and rejection of a duplicate charge. |
| `delivery` | Gateway | Connect an approved inbox. Confirm receiving, suppression, permission and a paused send in a private provider sandbox. An active mailbox alone grants no right to contact someone. |
| `assistant` | Gateway | Check that an assistant tool sees only the current workspace and respects agent access. |
| `monitoring` | Workspace | Observe a trace at the [receiver](telemetry.md). The Cloudflare receiver only accepts its configured workload identity. |
| `live` | Workspace | Use a session connection to the same database. Test a change in a second browser session. Verify reconnect and polling fallback. |
| `platform` | Research, delivery, direct, assistant, monitoring and live | Confirm the full sales workflow above. Repeat after a deployment, a grant change or a key rotation. |
| `graph` | Gateway | Optional. Confirm an approved Aura database, minimal graph contents, a current sync and removal after sharing stops. |
| `registrar` | Delivery | Optional. Confirm the specific workspace is allowed to use Cloudflare. Check a read-only quote. Purchasing a domain is a separate approved action. |

The public `GET /api/health` returns `configuration.<profile>.configured` and `missing`. The existing `ok` field and `pnpm run doctor` without arguments evaluate the full legacy integration inventory, including unrelated optional services. The endpoint returning HTTP 200 demonstrates reachability. It cannot establish availability of an installed client, an active grant, a valid database schema or permission to spend. The endpoint must never contain a client secret, database address, recipient, workspace ID or provider response.

For a private preview, preserve a separate origin, installation, callback, storage and secrets. An origin mismatch with the published manifest stays visible until the reviewed release configuration matches. Never route preview events or OAuth callbacks to a customer installation to turn a check green.

For the delivery profile, set `SCALAR_DELIVERY_LANES` only after a [controlled capacity check](delivery.md#change-delivery-capacity). Empty or absent selects one. An unsupported width fails the check. Confirm the Inngest registration after a change. A valid setting cannot verify provider capacity, grant state or a running worker.

## Workspace evidence

Sign in as an administrator through Admetos. Select the intended organization, then open **Settings > Connections > Workspace checks**.

- **Activity and permissions** reads one Postgres snapshot using the database clock. Receipts cover the preceding 24 hours. Settings and outstanding reviews reflect current state, including older unresolved requests. Choose **Refresh checks** to take a new snapshot.
- An accepted publication confirms delivery to the bus. Confirm processing separately in the destination. A quiet organization can have working subscriptions with no recent events.
- Admetos agent activity counts successful MCP calls under Admetos agent principals. Local keys, denied requests and assistant admission alone do not qualify.
- A shared charge requires a paid metering row for this issuer and organization with a hold and ledger entry. Treg requires a settled receipt from a supported route within the original ceiling. A manual cost adjustment is excluded. A receipt is evidence of a past operation. It is never a fresh spending grant.
- A successful inbox sync says nothing about current contact permission or delivery to an inbox. Check the sending gate, exclusion list, approval, provider restrictions and recipient history separately.
- **Deployment settings** reports the platform profile. The optional graph and registrar have their own checks. Configuration is deployment-wide. Workspace controls and receipts remain organization-specific.

## Events and recovery

Select **Check Events** to make a read-only request. The controller authenticates the current administrator, verifies the signed-in organization, asks Events for its installed app subscriptions and verifies membership again after the network call. It returns counts, with no event bodies, identifiers, keys or destinations. The check is limited to six requests per workspace per minute.

1. Compare the number of readable local keys with active event types. One active subscription per required type must point at the expected endpoint and match a local key that Scalar can open. Key readability alone cannot prove the remote sender uses it. Confirm one signed delivery in the test organization.
2. Inspect disabled, paused, repeated, unmatched or failing subscriptions. A missing queue count is unknown. Held deliveries need attention. In-flight deliveries may be normal. Check receiver availability, the current grant and the latest successful processing before changing a subscription.
3. The daily `ensure-admetos-subscriptions` job installs missing subscriptions, retains ambiguous records for review and stores replacements before removing redundant endpoints. When cleanup is necessary it refreshes the inventory and checks for held or in-flight work. Treat a failed result as a reconciliation task. Avoid overlapping manual runs.
4. For a key mismatch, restore the approved key or perform a reviewed migration of encrypted records. Do not keep changing the key or delete a paused subscription to force a pass. Re-enable or redeliver from Events only after resolving the underlying issue. Verify an idempotent downstream result.
5. Recheck the bus, reload the snapshot and compare source and destination receipts. If a write may already have happened, preserve its original request key and reconcile before retrying.

See [Admetos integration](../admetos.md), [operator telemetry](telemetry.md) and [the product map](../blueprint/README.md).
