# Domains and agent inboxes

Use the Sales desk under **Domains** to request an address. Set the active Admetos workspace first. Search a full address to see the matching request, or search part of one to page across a team. Each row has an admin history. Use **Settings > Inboxes** for activation and limits.

Scalar owns the request, the link to the inbox, drafts, approvals and the contact's suppression record. Cloudflare is authoritative for registration and renewal. AgentMail controls the provider inbox and domain verification. The Admetos workspace, current role and gateway policy must all permit the action.

## Choose a channel

| Need | Path | Guard |
| --- | --- | --- |
| Answer a request from an existing contact | AgentMail on a verified custom domain | Match inbox, contact, From, To, thread and inbound provider ID. Use the provider's structured DMARC result for the From domain. Review the draft. |
| Evaluate a possible new account | Admetos Research and Treg | A verified address identifies a possible recipient. It confers no marketing permission. |
| Prepare a campaign | An eligible sending provider with an explicit acceptable-use policy for the audience | Check lawful basis, geographic restrictions, opt-outs, evidence, address, plain unsubscribe path and sender limits. Stop if permission is unclear. |
| Stop activity | Pause sending or suppress the exact contact | Review pending and ambiguous sends before resuming. Keep the suppression effective across campaigns. |

[AgentMail excludes unsolicited outreach](https://www.agentmail.to/docs/knowledge-base/cold-outreach), including from custom domains. Scalar confines this provider to verified responses. An agent cannot turn a cold message into a valid response by labeling it a reply. Do not use artificial exchanges, purchased address lists, domain cycling or impersonation.

## Request and approval

1. Confirm the intended speaker and purpose. A member or a delegated agent can request one address. Repeating a request returns the same workspace record.
2. A workspace admin connects the provider key in **Settings > Connections**. Keep `MAILBOX_SECRET_KEY` in the server secret store. Store no credentials in tasks, logs, guides or tool arguments. A provider key change pauses every linked AgentMail inbox and invalidates previous authorization for new ones.
3. Use an owned domain, or review a standard one-year USD quote through the optional Cloudflare registrar connection. A purchase is a nonrefundable charge on the connected Cloudflare account. Automatic renewal is off. An explicit admin purchase and a matching live price are required. No purchase is made through MCP. This third-party fee is separate from Admetos research credits.
4. Select **Use owned domain** after confirming DNS control. Scalar registers or checks the domain in AgentMail with inbound delivery and feedback enabled. Resolve any conflicting mail routes with the owner. Review MX priority, SPF, DKIM and DMARC. Never replace a production MX record or create duplicate SPF policies to pass a check.
5. Review the provider records in Scalar. The verification endpoint can return an empty success response. Scalar fetches the actual domain again. Approval requires the exact domain, valid records including inbound MX, and verified provider status.
6. A verified approval lasts 24 hours, for one exact address and provider connection. **Withdraw approval** prevents an outstanding approval from starting a new order. An admin or a permitted delegated agent can create the inbox. Admetos approvals still apply to external effects. The provider may bill its own fees.
7. Newly linked AgentMail inboxes are paused. An admin tests the connection and reviews sender identity and the daily ceiling before resuming. A successful connection test cannot resume a paused sender. Monitor complaints, replies, opt-outs, bounces and sync health. A ramp is a ceiling for genuine correspondence.

## Registrar configuration

Set `SCALAR_REGISTRAR_ACCOUNT` and a narrowly scoped `SCALAR_REGISTRAR_TOKEN` only on the intended server. `SCALAR_REGISTRAR_WORKSPACE` must match the exact Scalar workspace ID bound to the Admetos organization. Leave these unset for owned domains only. Never accept them from a web client or an agent.

The [registrar adapter](../../src/lib/sales/registrar.ts) uses `POST /registrar/domain-check`, `POST /registrar/registrations` and `GET /registrar/registrations/{domain}/registration-status` under the configured Cloudflare account. Only standard registrations at or under $100 USD are eligible. Recheck any price change. Monitor expiry in Cloudflare and arrange renewal separately.

| Signal | Action |
| --- | --- |
| Confirm order | Wait for the next allowed check. Read the current Cloudflare registration. Never place a second order after a timeout. |
| Action needed | Resolve the registration or billing issue in Cloudflare, then check again. |
| Order failed | Check the exact domain and charge with the account owner. No automatic retry. |
| DNS setup | Review the provider's current records. Allow propagation. Verify and approve again. |
| Review again | A current admin must recheck DNS and authorize the specific address. |
| Confirm inbox | Use **Check inbox**. Match the provider ID, email and original client ID. An absent receipt remains unresolved for at least two minutes. |
| Disconnected | Confirm the original provider account and address before reconnecting. A recovered inbox is paused. |
| Unknown delivery result | Check sent mail and the provider receipt. Reconcile before any retry or removal. |

## Review and renewal

Open Operations and follow the queue link, or filter **Domains**. An unconfirmed or expired purchase takes priority over recovery. Recovery includes an interrupted creation and a linked request without a matching AgentMail inbox. A connected SMTP address with the same name cannot resolve it. DNS and setup lists show the remaining open requests.

| Operations field | `sales_mailboxes` queue | Next action |
| --- | --- | --- |
| `registrationReview` | `registration` | Inspect missing, failed or expired orders |
| `inboxRecovery` | `recovery` | Match the provider receipt and address |
| `domains` | `setup` | Review the request or current authorization |
| `dns` | `dns` | Check the records at the DNS provider |
| `renewals` | `renewal` | Review domains due to expire within 30 days |

Renewals count distinct purchased domains. A domain can need both renewal and address setup. Operators can manage billing in Cloudflare, then use **Refresh registration** in Scalar. This reads the [current domain resource](https://developers.cloudflare.com/api/resources/registrar/subresources/registrations/methods/get/) and records its expiration and automatic renewal setting. Checks wait at least five minutes between attempts for a confirmed order. A mismatched or inactive receipt cannot extend the date. Scalar makes no renewal purchase. The reminders cover domains bought through Scalar. Track third-party registrations with their own registrar.

## Agent path and monitoring

Search for `sales_mailboxes` with `q`. Read at most 50 addresses. At 50 results, send the last ID as `cursor` with the same filter. Use `sales_request_mailbox` with `domain` and `username`. After the admin confirms ownership, use `sales_provision_mailbox` with `id`, follow any Admetos approval and check the resulting status. Stop on uncertainty. Use `sending_status` to distinguish remaining campaign room from overall inbox capacity.

Incoming sync uses the [provider's page tokens](https://docs.agentmail.to/api-reference/inboxes/messages/list) within a fixed time range. A partial database write holds sending and preserves the checkpoint. Replaying a page deduplicates inbox and message IDs. Use [structured sender validation](https://docs.agentmail.to/api-reference/inboxes/messages/get). Unverified mail stays visible for a person. A detected opt-out remains effective. Edited responses return to review.

Operations and [trace monitoring](telemetry.md) separate the action, wait and result. Never log addresses, provider ids, DNS values or message bodies in shared observability. Admin history shows the order of decisions without a secret or provider payload.

## Verification and source history

Run the [signed local lab](../../scripts/admetos-lab/README.md). Its Cloudflare and AgentMail handlers use reserved domain names and never deliver real email. A passing simulation does not certify a production registrar account, sender reputation or deliverability.

Compared [the inbox branch](https://github.com/mosnin/Sicarii/tree/5a5fcf71), [agent mailboxes and outreach](https://github.com/mosnin/Sicarii/tree/f1d00d42) and [outreach limits](https://github.com/mosnin/Sicarii/tree/70b5220c) against [AgentMail domain verification](https://docs.agentmail.to/api-reference/domains/verify), [domain configuration](https://docs.agentmail.to/api-reference/domains/get) and [inbox creation](https://docs.agentmail.to/api-reference/inboxes/create).

## Check inbox history

Use **Settings > Inboxes** to see pending pages, the last completed read and connection failures. A partial page is progress. The checkpoint advances only when all fetched messages are durable. In a paginated backlog the read time is limited to the start of the first page. A renewal after an expired cursor starts a new observation window and retains older completed spans. Do not backdate coverage to the inbox creation time.

For outreach counted against a sending limit the selected inbox needs a completed read within 30 minutes. Pending pages, unreadable active inboxes and unclassified inbound messages can defer outreach across the workspace. Three unsuccessful reads place a hold. A successful read can clear its own automatic hold. Manual pauses persist. Check other inboxes before resuming, especially after an interruption.

Exact address matches can associate inbound mail with a single CRM contact. A duplicate address requires review. Automatic processing preserves detected opt-outs, bounces and company stops during recovery. A form, request or booking older than two days or with a timestamp over five minutes ahead cannot create an automatic meeting, lead, answer or acceptance handoff. Check **Conversations** and verify dates before acting. Historical mail can still affect [outcome evidence](outcomes.md). A read window records successful provider synchronization. It cannot prove delivery, inclusion in the inbox or that no message was deleted upstream.
