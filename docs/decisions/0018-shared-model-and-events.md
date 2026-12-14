# 0018 - Scalar in the Admetos shared model

**Date:** 2026-12-07 · **Status:** BUILT (code, tests green; off until configured) · **Owner:** the engineer

## The decision

Scalar names its records in the Admetos shared model and speaks on the event
bus. contact is a person, company is an organization (Scalar owns
organizations), deal is work, conversation is a thread. It publishes
contact.created, contact.updated, deal.won and deal.lost through an outbox,
and turns TellMe responses whose respondent agreed to share into contacts.
Details: `docs/admetos.md`.

## Why these mappings

- **company is an organization.** The tenth universal kind exists for exactly
  this noun, and the CRM is where a workspace's companies live. A contact card
  points at its company by Ref so other apps can group people without copying
  the company.
- **conversation is a thread whose id is the contact's id.** Scalar keeps one
  merged email and social history per relationship; inventing a thread id
  would name something the product does not have. Its messages are never
  published.
- **deal amount and currency ride in data, null when unknown.** Revenue proof
  reads them; null keeps "not recorded" apart from zero.

## The accuracy rule, applied to intake

Email is the strong identifier; name and company can only veto. One fitting
contact is filled where empty, never overwritten; zero or two make a new
contact. A wrong merge puts a stranger's answers on someone's record and
cannot be undone cleanly; a duplicate can.

## Gates

| Gate | Verdict | Rung |
|---|---|---|
| Desirable | PASS - a form answer lands in the CRM without retyping, with where it came from | asserted |
| Feasible | PASS - typecheck, lint, tests | tested (offline fake bus and database) |
| Deliverable | PASS - new tables and two nullable columns, env-gated | reasoned |
| Viable | n/a | - |

## Debts owed to reality

- `pnpm db:deploy` for the four tables and the deal value columns.
  `prisma/supabase-setup.sql` is now generated from the schema
  (`scripts/supabase-sql.mjs`, checked by `tests/supabase-sql.test.ts`), so the
  hand-run path carries them too.
- Set `ADMETOS_EVENTS_URL` and `ADMETOS_WEBHOOK_SECRET_KEY`; one live delivery
  from TellMe and one publish observed on the bus.
- Bulk enrichment, share-to-team copies, radar discoveries and the company
  pages' contact creation now publish, one event per changed contact. Scalar
  has no CSV import, and autopilot creates no contacts. The contact's `status` WON and LOST (separate from pipeline stages) is not a
  deal event.
