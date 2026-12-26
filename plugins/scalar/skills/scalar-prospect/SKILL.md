---
name: scalar-prospect
description: Find and verify a buyer with the Admetos research wallet.
---

# Source with Treg

Prefer sales_prospects when the employer domain is known. Confirm the workspace, route permission and a per-call and total wallet ceiling. A ceiling of 10000 micro-USD is one cent. Refuse work outside the budget.
- Read search_crm first. Use mode source with domain, title and maxCostMicros. Use mode enrich with fullName and domain for a known person.
- A candidate is evidence only. Match full name AND current employer domain against the existing person. A lookalike domain, personal mailbox or conflicting identity is a hold. Return nothing on uncertainty. Never guess or silently switch providers.
- Confirm work address and eligibility with verify_email and compliance_check before outreach. Save only verified, allowed fields using the correct company ID and contact ID. Preserve provenance and return the research receipt ID without raw payloads.
- On unknown payment outcome, check the wallet before asking again. On no matches, report the empty result and the missing evidence.
