---
name: scalar-prospect
description: Find and verify a buyer with the Admetos research wallet.
---

# Source with Treg

Prefer sales_prospects when the employer domain is known. Confirm the workspace and spend authority. Read sales_budget once. Check agentRemaining and maxCallMicros against your approved ceiling. This local cap cannot grant an Admetos wallet charge. A ceiling of 10000 micro-USD is one cent. Refuse work outside the budget.
- Read search_crm first. Use mode source with domain, title and maxCostMicros. Use mode enrich with fullName and domain for a known person.
- Use one stable requestKey per paid intent. Keep the same key and parameters across retries. Without a key the same input and actor reuse the first operation for the UTC day. A replay may have only a receipt. Never change a key to evade a hold.
- On pending_approval, keep its ID and follow admetos_approval. Billing needs an admin and the independent approvals shown by Admetos. A mandate cannot replace them. Wait for a decision instead of submitting the lookup again.
- A candidate is evidence only. Match full name AND current employer domain against the existing person. A lookalike domain, personal mailbox or conflicting identity is a hold. Return nothing on uncertainty. Never guess or silently switch providers.
- Confirm work address and eligibility with verify_email and compliance_check before outreach. Return the operationId to an admin for review in Sales > Research. Saving a contact grants no send authority. Preserve provenance and return the research receipt ID without raw payloads.
- On unknown payment outcome, check the wallet before asking again. On no matches, report the empty result and the missing evidence.
