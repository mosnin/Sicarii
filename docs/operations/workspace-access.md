# Workspace controls and incident response

Use Admetos to establish a seller's identity and select an organization. An installation, a person's membership and permission to run a particular tool are three separate decisions. Scalar stores the workspace CRM, task history and delivery decisions.

## Start in the right workspace

1. From the Admetos product list open Scalar, then Open Sales desk. The launch panel requires an active installation and the first-party server registration for the Scalar production endpoint. The general site link and documentation can be available before installation.
2. Accounts confirms the organization. Scalar includes its immutable ID in the signed login flow. An account chosen at the issuer must return that same organization. A malformed, repeated or conflicting hint stops the launch. A different workspace remains accessible by explicitly switching.
3. Check the workspace and your role in Settings. Use Switch workspace to choose a different organization. Names in the switcher reflect previous sessions. Sign-in confirms current access even for a remembered workspace.

The session cookie identifies a person and a workspace. It can change in a second tab. App requests carry `x-scalar-view`, an opaque marker for the rendered pair. A mismatch returns 403. Reload before continuing and reconcile any action already submitted. The marker cannot select a tenant or grant permission. External clients authenticate independently.

## Who can change what

| Action | Member | Admin |
|---|---|---|
| Review CRM records and work in the project queue | Yes | Yes |
| View masked keys and agent activity | Yes | Yes |
| Create, recolor or revoke a workspace API key | No | Yes |
| Change agent access or permit agent purchases | No | Yes |
| Pause delivery or disable autopilot | Yes | Yes |
| Resume delivery or enable autopilot | No | Yes |
| View inbox status and daily use | Yes | Yes |
| Connect, test, update or disconnect a mailbox | No | Yes |
| View and rotate inbound voice links or manage shared channel credentials | No | Yes |
| Change delivery rules, shared webhooks or billing | No | Yes |
| Edit research limits and review spending receipts | No | Yes |

The role comes from Admetos. Scalar checks current membership again in the same database transaction as sensitive key, voice, access and settings changes. If a role is withdrawn while a change is waiting, that change is refused. For the sales work queue, withdrawal also holds matching active leases for reconciliation. A losing browser request cannot overrule a newer membership decision.

## Agent access

Prefer Admetos MCP for new deployments. Request the minimum capabilities for the project, check the tool declaration and obtain the required approvals. The gateway, local permissions and [research limits](research.md) apply independently. A CRM record or an installed app does not imply consent to contact a person.

A workspace administrator can create a dedicated Scalar key for an integration that needs direct access. The secret appears once. Store it in the integration's secret manager. Leaving the page, selecting Done or waiting five minutes hides it. If a request times out, refresh the list and revoke any unexpected key before retrying. Color is only a visual identifier. Keep separate keys for unrelated integrations.

1. To stop a particular integration, revoke its key in Settings, Agent. Revocation preserves the record. To stop all new agent calls, turn off agent access. Existing keys remain stored.
2. If delivery should stop, also pause sending in Settings, Sending. These are independent controls. A provider can still complete a request it already accepted.
3. Inspect held project tasks, provider receipts and the agent log. Use a fresh receipt to reconcile side effects before returning work to the queue. Re-enabling agents cannot automatically resolve a hold.
4. For a billing incident, turn off agent purchases and check Admetos approvals and wallet receipts. Direct agent payments also require the workspace purchase and agent switches. A successful authorization decision does not establish a successful payment.

## Phone and email providers

Configure a deployment-specific secret manager entry for `MAILBOX_SECRET_KEY` before enabling new connections. Newly saved provider keys are sealed. Existing AgentPhone keys in the original storage format remain readable. Replacing a phone key or disconnecting invalidates the voice webhook and switches off voice. When enabling it again, use Show link and update AgentPhone over a trusted channel. Never paste that URL into a project report, tracing attribute or support ticket.

## Verification

Run [the isolated rehearsal](../../scripts/admetos-lab/verify.mjs) with a disposable PostgreSQL installation and the matching Accounts source. It signs in an owner, accepts a member invitation, checks the operator stops, exercises role restrictions and changes workspaces. The optional browser leg uses synthetic provider data, a mock clipboard and a disabled external network. Use `tests/workspace-changes.test.ts` with `SCALAR_LOCAL_FIXTURE=1` only against the disposable fixture. It covers role changes under contention, audit pagination at equal timestamps, overlapping schedule edits and agent billing switches without moving funds.
