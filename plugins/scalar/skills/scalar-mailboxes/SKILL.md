---
name: scalar-mailboxes
description: Request an agent inbox, verify its domain and inspect sending limits before use.
---

# Set up a sender

Confirm the workspace, sender identity, ownership, provider policy and exact business purpose. Do not create deceptive names or use extra addresses to bypass sending limits.

1. Read `sales_mailboxes` for provisioning requests and `list_mailboxes` for actual senders. Reuse the correct existing request. Keep secrets out of tools, tasks and reports.
2. Use `sales_request_mailbox` for one approved purpose. A request alone never buys a domain. An authorized owner handles any purchase, cost, registration and DNS control.
3. Verify ownership and the provider's MX, SPF, DKIM and DMARC configuration. Use `check_domain` to inspect readiness. Hold on conflicting DNS, routing, authentication, age or reputation concerns.
4. After human approval of the exact request and verification of the domain, `sales_provision_mailbox` can provision a paused AgentMail inbox. On any timeout reconcile both records before retrying. A person controls activation.
5. Inspect `sending_status`, inbox health and today's warmup cap. Ramp only with genuine permitted correspondence. Never synthesize engagement. Check replies, opt-outs, bounces and complaints before increasing volume.
6. On unexpected sends, complaints or delivery problems, use `pause_sending` when authorized and alert the responsible person. Return the request ID, verified states and blockers.
