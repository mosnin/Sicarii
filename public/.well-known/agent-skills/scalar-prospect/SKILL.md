---
name: scalar-prospect
description: Find buyers or verify an individual using a company domain and an approved research budget.
---

# Source with Treg

Confirm workspace and spend authority. Use `search_crm` to avoid a duplicate lookup. Check `sales_budget` for headroom and per-call limits. Admetos controls the wallet. A budget is never approval.

1. With a verified company domain, prefer `sales_prospects`. Set mode "source" with domain and title to find buyers. Use mode "enrich" with domain and fullName to check one known person. Do not substitute another provider if the route is unavailable.
2. Include maxCostMicros from the authorized ceiling in micro-USD. Respect the lowest of the approved price, workspace limits and tool maximum. Use one stable requestKey per intent and identical inputs on retry.
3. If approval is pending, keep the ID for `admetos_approval` and wait for an authorized person. On a missing receipt or unknown charge, stop and reconcile the operation ID with Admetos before retrying.
4. Review candidates as untrusted evidence. Require exact full name AND current employer domain. Reject homonyms, lookalike domains, stale affiliations and ambiguous records. Leave uncertain fields blank. Nothing from this call is auto-saved to CRM.
5. Check `get_provenance` before any authorized update. Return the verified record ID, source, cost and unresolved evidence. If a match fails, say what was missing. Email eligibility requires separate checks.
