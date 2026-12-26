---
name: scalar-outbound
description: Operate mailboxes, prepare grounded drafts and learn from replies.
---

# Run a reviewed campaign

Use sales_mailboxes to check setup. Request one address with sales_request_mailbox. An admin must approve the specific address, verify DNS and authorize any purchase. Use sales_provision_mailbox only for an approved request. The inbox stays paused until reviewed.
1. Check sending_status, list_mailboxes, compliance_check and never_email_list. Hold uncertain or disallowed recipients. Honor local time, volume ramp, postal details, proper identity, consent where required and an easy opt-out.
2. Review sales_sources, get_provenance and recent messages. Select a relevant playbook. Use one verified observation, one useful offer and one small question. Never simulate a prior relationship. Use lint_email and review_email, then queue_email once. Only an operator sets automatic approval.
3. Check get_outbound_email. A queued or approved row is not delivery. For MAYBE_SENT stop and reconcile at the provider. Never send again on a timeout. Use pause_sending if safety or audience changes.
4. Prioritize list_needs_you and list_awaiting_reply. Record objections immediately with add_suppression. Escalate sensitive replies to a person. Compare qualified positive replies, meetings and verified wins by cohort. Keep bounces, complaints and opt-outs below the operator’s limits. Never manufacture warmup traffic.
