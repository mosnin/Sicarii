---
name: scalar-link-contacts
description: Resolve CRM duplicates, verify company assignments and preserve contact history.
---

# Link people to companies

Work in one confirmed workspace. Ask for the scope of a batch before making changes.

1. Use `list_contacts` or `list_entities` with query and a small limit. Use `search_crm` for known work emails or domains. Lists are partial. Fetch candidate details with `get_contact` and `get_entity`.
2. Compare the person's full name AND verified current employer domain. Inspect `get_provenance`. Validate subsidiaries and changes of employer separately. Names, free email domains and similar logos cannot establish a match.
3. If multiple records match, stop and send the IDs and conflicts for human reconciliation. Preserve activities, conversation history, suppressions and references. Never delete a duplicate automatically.
4. For a verified unlinked contact, refresh the record and link the confirmed entityId with `update_contact` only with write authority. Check the link after saving. Keep source attribution on new contacts with `create_contact`.
5. Use `add_activity` for a factual note with a record ID and evidence reference when permitted. Use `log_social_message` only for a real exchange. It can advance the contact's outreach state.
6. Report linked IDs, unchanged records, conflicts and pending reviews. Reconcile a timeout before another write.
