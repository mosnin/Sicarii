# Scalar - Knowledge Index

[Sales platform map, journeys, branch inventory and release gates](blueprint/README.md)

[Research operations and signed integration checks](operations/research.md)

> The map of all deep context. `CLAUDE.md` (Tier 1) is always loaded; this index
> (Tier 2) is the single entry point to everything below, loaded on demand. For
> any task: *where does the knowledge live, and do I need it right now?*

## Foundation - the immutable inputs (owned by vision + the human)

| Doc | What's there | Read when |
|-----|--------------|-----------|
| `foundation/north-star.md` | The taste calibration - soul, five-second promise, the bar. The Ratchet reads this. | ✅ set - read for any desirability/taste call |
| `foundation/product.md` | **What Scalar is** - identity, moat, objects, capabilities, scope, model. The source of truth for what we're building. | ✅ set - read before any product/feature work |
| `foundation/valueprop.md` | **Positioning & messaging** - one-liner, differentiation table, pillars, voice. | ✅ set - read before any copy/positioning |
| `foundation/value-proposition.md` | Earlier value-prop notes (superseded by `valueprop.md`; kept for history) | ⚠️ legacy |
| `foundation/prd.md` | The build brief - features, rebrand, IA, integrations | ✅ set - read before feature work |
| `foundation/brand-kit.md` | Voice, look, feel | _not yet provided (colors set in `src/app/globals.css`; logo `public/logo.svg`)_ |
| `foundation/user-experience.md` | Flows, the felt experience | _not yet provided_ |

## Decisions - the memory of *why* (Gate Cards)

| Doc | What's there | Read when |
|-----|--------------|-----------|
| `decisions/heading.md` | The current aim - what to work on next. Ratchet reads this **first**. | Every session |
| `decisions/README.md` | The ledger: patterns that pass, debts owed, kills. Ratchet reads this. | Every session |
| `decisions/0001-foundation-and-rebrand.md` | Build Scalar on the fortitudo scaffolding; rebrand; Prisma/Clerk/Supabase stack | Revisiting the foundation |
| `decisions/0002-crm-on-prisma.md` | Remove agency app; Prisma migration; CRM contacts CRUD + email store | Revisiting the data layer / IA |
| `decisions/0003-entity-model-context-engine.md` | Entity model + Entity↔Contact; Synthoz client; build verified | Revisiting entities/enrichment |
| `decisions/0004-secure-mcp-and-api-keys.md` | Secure MCP server (12 tools) + per-user API keys + shared ops layer | Revisiting agent access / MCP |
| `decisions/0005-scalar-agent.md` | Scalar agent at `/agent` - OpenAI, 13 tools, fresh-context + pgvector vector memory | Revisiting the agent / memory |
| `decisions/0006-the-four-moments.md` | The plan from reliable (6/10) to exceptional: four choreographed moments, two agent waves, founder gates | The cycle in flight |
| `decisions/0007-x402-agent-payments.md` | x402 agent payments: USDC top-ups + 30-day plan purchase over HTTP 402, env-gated, idempotent on the on-chain nonce | Revisiting billing / agent autonomy |
| `decisions/0008-social-channels.md` | Social channels: profiles on contacts, find_socials discovery (accuracy rule intact), ContactSocialMessage + unified Conversations, source attribution | Revisiting social / conversations |
| `decisions/0009-teams-v1.md` | Teams v1: Clerk Orgs + synthetic workspace accounts, lead sharing (deep copy + dedup-merge), workspace agent keys with attribution, team plan $299/30d | Revisiting teams / workspaces |
| `decisions/0016-twenty-structure.md` | UI revamp: Twenty's structure and finish (drawer, page panel, tables, tags, 4/8px, 13px) on Scalar's baby-blue palette, ASCII and bento Home kept | Revisiting the design system / shell |
| `decisions/0019-inset-card-shell.md` | The signed-in shell: sidebar on the window, one inset card, 52px view header, CRM lists grouped by stage (supersedes 0016's drawer and page panel) | Revisiting the shell / lists |
| `decisions/0017-sign-in-with-admetos.md` | Sign in with Admetos: env-gated OIDC relying party, the only sign-in when on; org = team workspace; back-channel logout | Revisiting auth / identity |
| `decisions/0018-shared-model-and-events.md` | Admetos shared model: contact = person, company = organization, deal = work, conversation = thread; contact and deal events through an outbox; TellMe responses become contacts under the accuracy rule | Revisiting Admetos events / intake |
| `decisions/0020-signals-and-panels.md` | Signals on contacts and companies from three detectors (Scalar activity, the Admetos Graph, enrichment) under the accuracy rule; BI panels as a closed vocabulary, the Insights page and MCP tools | Revisiting signals / reporting |
| `decisions/0020-outbound-loop.md` | The outbound loop: sending from the operator's inboxes, the Outbox and gate, replies and opt-outs, campaigns and writing, prospecting signals, channels (webhooks, texting, mentions, calendar, numbers), agent kill switch. Clean-room from Sellbird's feature list | Revisiting sending, replies, campaigns, channels |
| `decisions/0010-budgeted-autopilot.md` | Budgeted Autopilot: propose a spend plan (draft), human-only approval, atomic per-category budget guard on top of the real credit meter, scheduled execution loop (discovery/enrichment/outreach) over the existing Inngest cron | Revisiting autopilot / scheduled agent budgets |

## Working knowledge (grows with the product)

| Area | What's there | Owned by |
|------|--------------|----------|
| `product/` | Specs, flows, requirements as they evolve | Vision + the human |
| `engineering/` | Architecture, systems, interfaces, trade-offs | The engineer + the producer |
| `operations/` | Production, economics, go-to-market, metrics | The producer + the banker |

## Interfaces

| Doc | What it covers |
|---|---|
| [`admetos.md`](admetos.md) | Sign in with Admetos: turning it on, token checks, account linking, org to workspace, sessions and back-channel logout |
| [`OAUTH.md`](OAUTH.md) | The OAuth 2.1 authorization server at `/oauth/*`: endpoints, scopes, PKCE + rotation + replay rules, storage, env vars, how to register a client |

## Audits

| Doc | What it covers |
|---|---|
| [`engineering/repo-audit-2026-06-06.md`](engineering/repo-audit-2026-06-06.md) | Security + ops + PR-process audit of `main` and PRs #1 - #18 |
| [`engineering/mcp-audit-2026-06-08.md`](engineering/mcp-audit-2026-06-08.md) | MCP connection audit: connectivity/protocol + tool coverage for external agents |
| [`engineering/scale-audit-2026-06-08.md`](engineering/scale-audit-2026-06-08.md) | Full scale-readiness audit (7 parallel auditors): fixes shipped + items owed before scale |
| [`engineering/claims-audit-2026-06-09.md`](engineering/claims-audit-2026-06-09.md) | Claims-vs-delivery audit: every public claim reconciled against the code; P0 integrity gaps |
| [`engineering/claims-audit-2026-06-09b.md`](engineering/claims-audit-2026-06-09b.md) | Claims re-audit after the fix pass: integrity gaps closed; metering ordering bug found + fixed |
| [`engineering/world-class-plan-2026-07-02.md`](engineering/world-class-plan-2026-07-02.md) | Synthesis of 4 parallel audits (OWASP, structure, perf, Playwright): waves 1+2 shipped, founder actions, next cycles |
| [`engineering/mcp-audit-2026-07-11.md`](engineering/mcp-audit-2026-07-11.md) | Deep MCP re-audit (45 tools): isolation + metering clean; 3 P1s found and fixed same-cycle; open items + agent coverage gaps |
| [`engineering/teams-plan-2026-07-11.md`](engineering/teams-plan-2026-07-11.md) | Teams/workspaces architecture plan: Clerk Orgs + synthetic workspace account, lead sharing semantics, v1 cut (designed, not built) |
| [`product/sellbird-gap-analysis-2026-12-09.md`](product/sellbird-gap-analysis-2026-12-09.md) | Sellbird (AGPL, reference only) vs Scalar: 61 features we lack, led by the whole outbound loop (send, replies, opt-outs, gate); founder calls owed |

---

**Maintenance:** update docs in the same breath as the change; one fact, one home;
date and status everything; index a new doc here the moment you add it. Stale docs
mislead - treat drift as a bug.
