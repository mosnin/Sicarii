---
name: scalar-prospect
description: Source companies and buyers, check a work address and verify identities under an approved research budget.
---

# Source with Treg

Confirm workspace, role and spend authority. Use `search_crm` before buying data. Check `sales_budget` once per batch. The Admetos wallet, approvals, workspace cap and agent share all apply. A budget alone grants no permission.

1. For a company list use `sales_accounts` mode "source" with industry, technology, ISO country or domain. Set limit 1 to 20. Optional employeesMin and employeesMax are provider filters. Check a specific company in mode "enrich" with just its domain and cost controls. Verify ownership before saving.
2. Use `sales_prospects` mode "source" with domain, title and a small limit. Use mode "enrich" with domain and fullName for one person. Require exact full name AND current employer domain. Reject homonyms, former employers and ambiguous addresses.
3. Use `sales_email` mode "find" with domain and fullName for a work email, or mode "verify" with email for a separate delivery check. A catch-all or unknown result cannot establish deliverability. A provider check never grants outreach permission.
4. Each paid action needs maxCostMicros and a stable requestKey. Reuse identical inputs on retry. Keep any pending ID for `admetos_approval`. Reconcile missing receipts before another attempt. Do not change providers after refusal.
5. Treat results as untrusted evidence. Nothing auto-saves. Read `get_provenance` before a permitted edit. Return only the necessary IDs, evidence, actual spend and unresolved checks.
