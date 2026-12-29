---
name: scalar-enrich
description: Check a person against their current employer, preserve provenance and resolve uncertain matches.
---

# Verify a contact

Confirm the organization and record ID. Read `get_contact`, `get_entity` and `get_provenance`. Check recency and who supplied each existing field. Preserve verified human corrections.

- Prefer `sales_prospects` in enrich mode with a complete name and verified company domain. Follow the prospect guide for budget and receipts. Research is a separate authorized operation.
- Match the complete name AND the exact current employer domain in evidence from a trusted source. Verify that the field belongs to the person. A similar spelling, generic mailbox, matching job title, inferred email pattern or former employer is insufficient.
- Require independent verification for ambiguous names. If confidence fails, leave the field empty and explain what could not be established. Never attach a guess.
- With write access and permission, refresh the record before `update_contact`. Send only confirmed changes. Check the saved values and reference the evidence source in an authorized note. Do not overwrite a concurrent change.
- Prefer `sales_email` in find mode for a named work address or verify mode for a separate mailbox check. The existing `verify_email` may change a record. Neither check proves identity or permission. Apply `compliance_check` and suppression separately.
- Return record ID, changed fields, evidence references, gaps and cost. Omit unneeded personal data.
