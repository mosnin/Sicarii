---
name: scalar-outbound
description: Draft a relevant message, check recipient eligibility and review a campaign before activation.
---

# Prepare a campaign

Confirm workspace, purpose, approved audience, sender and jurisdiction. A sourced address gives no permission to contact someone.

1. Read `sending_status`, `list_mailboxes` and recent contact history. Require campaign room on an eligible sender. AgentMail is reserved for verified replies. Honor inbox ramps, workspace limits, pauses and local sending windows.
2. Confirm full identity, verified work address, lawful basis, recipient and provider rules. Check `compliance_check` and `never_email_list`. Stop on consent needed, missing facts, a prior objection or a suppression. Respect every opt-out.
3. Read current `sales_sources` and `get_provenance`. Choose one relevant framework with `list_playbooks` and `get_playbook`. Use one verified observation, a specific useful offer and one low-pressure question. Keep the sender, purpose, required address and opt-out clear. Never fabricate familiarity.
4. Test proposed text with `lint_email` and `review_email`. Both are checks. Resolve every hold. For a draft-only assignment return the text for review without queuing. Check autopilot state before any Outbox write.
5. An authorized `create_campaign` creates a draft. A person activates it. Check `get_campaign` and exact membership before `enroll_contacts`. Never enroll on the strength of a segment alone.
6. Reconcile via `get_outbound_email`. A queued message has no delivery guarantee. Stop on MAYBE_SENT and verify with the provider. Pause via `pause_campaign` on a bad sequence. Use `pause_sending` for a workspace-wide issue. Report IDs, holds and the decision needed.
