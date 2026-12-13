# 0020 - Signals and BI panels

**Date:** 2026-12-13 · **Status:** BUILT (code, tests green; Graph and enrichment detectors off until configured) · **Owner:** the engineer

## The decision

Scalar keeps signals: dated, sourced, scored facts on a contact or company
(job change, funding, hiring, tech stack, intent, reply, meeting). Three
detectors fill them, each behind a port: Scalar's own email, call and deal
activity; the Admetos Graph; the enrichment provider. A new signal is
published as `signal.detected` through the outbox.

Scalar also answers questions about its own data as panels: a closed
vocabulary (source, dimension, measure, filter, shape) that one resolver
answers and one renderer draws. The Insights page shows four built-in panels
(pipeline by stage, revenue won by month, signals by kind, days to close) and
any the workspace saved. Agents ask and save panels over MCP
(`query_panel`, `save_panel`, `get_panel`, `list_panels`, `delete_panel`).

## Why

- **Signals are when, not who.** Enrichment says who someone is; a signal
  says why to reach out this week. Keeping them as records (not notes) lets
  agents and panels count, rank and age them.
- **A closed vocabulary is what makes agent-authored panels safe.** An agent
  can only ask a question somebody could already ask: normalization drops
  anything not enumerated, and the resolver has one branch per value. Nothing
  is a query string, a script or a path into the database. The idea is
  Operate's panels as data, rebuilt small for a CRM.
- **Deal velocity needs the close date.** `pipeline_entries.closedAt` is
  stamped when a deal moves into Won or Lost and cleared when it reopens; a
  deal closed before the column existed falls back to its last update.

## The accuracy rule, applied to signals

The Graph is read by the record's own URN only: what Admetos joined to it
with `same_as` (and, for a job change, the same full name) and that node's
neighbours. The Graph's search matches card titles, so it is not used; a
same-name record nobody joined is never read. A provider fact is kept only
when the provider's own payload names the same company at the same domain;
the queried domain is never filled in for it. No signal beats a wrong one.

## Gates

| Gate | Verdict | Rung |
|---|---|---|
| Desirable | PASS - the CRM says when to act and how the pipeline is moving, for people and agents | asserted |
| Feasible | PASS - typecheck, lint, tests, the Admetos conformance kit including the compensation round trip | tested (offline fakes for the Graph, the provider, the bus and the database) |
| Deliverable | PASS - two new tables and one nullable column, additive; detectors off until configured | reasoned |
| Viable | PASS - enrichment detection charges one company aspect and only when it attached something | reasoned |

## Debts owed to reality

- `pnpm db:deploy` (or the regenerated `prisma/supabase-setup.sql`) for
  `signals`, `panels` and `pipeline_entries.closedAt`.
- The org grants `events:read` to Scalar's installation; one live Graph read
  observed.
- Explorium's funding and tech stack payloads read against a live account; no
  hiring facts come from the provider yet.
- Signals are not yet drawn on the contact and company pages.
