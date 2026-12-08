# 0017 - Sign in with Admetos

**Date:** 2026-12-07 · **Status:** BUILT (code, tests green; off until configured) · **Owner:** the engineer

## The decision

Scalar joins the Admetos family as an OpenID Connect relying party (app id
`scalar`). Opt-in by env (`ADMETOS_ISSUER`, `ADMETOS_CLIENT_ID`,
`ADMETOS_CLIENT_SECRET`): set, it is the only sign-in; unset, Clerk exactly as
before. Clerk stays installed. One resolver (`getAuthContext`) answers "who is
the current user" for both. An Admetos org is a team workspace on the 0009
synthetic-account pattern. Details: `docs/admetos.md`.

## Gates

| Gate | Verdict | Rung |
|---|---|---|
| Desirable | PASS - one account across the family | asserted by founder |
| Feasible | PASS - typecheck, lint, tests, build | tested (offline fake issuer) |
| Deliverable | PASS - new tables only, env-gated, no backfill | reasoned |
| Viable | n/a | - |

## Debts owed to reality

- Register the client at Admetos and set the three variables; `pnpm db:deploy`
  for the four tables. One live round-trip against the real issuer.
- Founder calls, open: what happens to personal-account data and to existing
  Clerk-organization workspaces once Admetos is on (an Admetos session is
  always scoped to one org's workspace); whether a first Admetos sign-in needs
  Scalar's own terms consent (the Clerk sign-up had a checkbox).
