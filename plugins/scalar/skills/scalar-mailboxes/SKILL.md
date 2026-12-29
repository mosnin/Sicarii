---
name: scalar-mailboxes
description: Request an agent inbox, verify its domain and inspect sending limits before use.
---

# Set up a sender

Confirm the workspace, sender identity, ownership, provider policy and exact business purpose. Do not create deceptive names or use extra addresses to bypass sending limits.

1. Read `sales_mailboxes` with q set to the exact address. To triage, use the queue from `sales_operations`. Map registrationReview to `registration`, inboxRecovery to `recovery`, domains to `setup`, dns to `dns` and renewals to `renewal`. At 50 results pass the last id as cursor with the same filters. Check `list_mailboxes` for connected senders. Reuse the correct existing request. Keep secrets out of tools, tasks and reports.
2. Use `sales_request_mailbox` for one approved purpose. A request alone never buys a domain. An admin confirms a one-year Cloudflare charge or uses an owned domain. If the order stalls, ask the admin to check its status. Never submit a second order.
3. Verify ownership and the provider's MX, SPF, DKIM and DMARC configuration. Use `check_domain` to inspect readiness. Hold on conflicting DNS, routing, authentication, age or reputation concerns.
4. Within the admin's 24-hour approval, call `sales_provision_mailbox` with the exact id. Follow the Admetos approval handle. If provisioning is unconfirmed, stop and ask an admin to check the existing inbox. New inboxes stay paused until an admin verifies and resumes them.
5. Inspect `sending_status`, inbox health and today's warmup cap. AgentMail permits verified replies here. Never use it for unsolicited outreach. Ramp only with permitted correspondence. Never synthesize engagement. Check replies, opt-outs, bounces and complaints before increasing volume.
6. On unexpected sends, complaints or delivery problems, use `pause_sending` when authorized and alert the responsible person. Return the request ID, verified states and blockers.
