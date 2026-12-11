# The Heading

> The one thing to push right now. Surfaced first by the Ratchet hook each
> session. Keep it to a glance; update it on every RECORD. (Volatile - the *aim*.)

## THE GOAL (founder, 2026-10-09) - supersedes the cycle below

Founder call, in order of the founder's message. This replaces the previous
"no new surfaces, providers, or tools" hard rule.

1. **Full UI revamp, Apple-level polish, Twenty aesthetic only.** Twenty's
   structure, density and finish (drawer + bordered page panel, hairlines,
   4/8px radii, 13px app body, tables, tags) - but **Scalar's own colors
   (baby blue `#5AB0E8` + white/charcoal), fonts, and the ASCII signature stay**.
   **The Home dashboard keeps its original bento layout**, finished in the
   Twenty style. Keep all functionality.
2. **Cold email: learn from Mautic** (github.com/mautic/mautic, GPL-3.0): port
   the useful cold-email logic as our own TypeScript (segments, campaign
   decision trees, DNC/suppression, bounce/complaint handling, tracking).
3. **Warmbly parity** (github.com/warmbly/warmbly, Apache-2.0): bring in
   everything from Warmbly that Scalar lacks (campaigns, unified inbox,
   warmup pool, deliverability, automations, integrations, realtime...), with
   Apache attribution. Start from the unmerged mailbox branches
   (`cursor/agent-mailboxes-*`, `cursor/scalar-outreach-mailboxes-7f5d`).
4. **Cloudflare as the backend.** Scope pending a founder call (see below).
5. **LinkedIn outreach** modelled on Linki (github.com/moaljumaa/linki).
   Linki's "Sustainable Use License" forbids offering it as a hosted service,
   which is what Scalar is, so its code cannot be copied in; the feature is
   built clean-room unless the author grants a license. Founder call pending.

Status: 1 shipped in code on `claude/dazzling-gates-83GU4` (Card 0016); founder observation owed. 2-5 not started; 4 and 5 wait on founder calls.

**Shipped in code 2026-12-09: Card 0020, the outbound loop** (founder: "build out" the
Sellbird gap list). Scalar now sends from the operator's inboxes behind the Outbox
and a deterministic gate, reads replies, honours opt-outs, runs campaigns, and has
webhooks, texting, mentions, calendar and numbers, each with its screen under a
new Outreach nav section, plus tabbed Settings and `/connect`. This covers most of goals 2 and 3
(cold-email logic and Warmbly-style campaigns, inbox, warmup, deliverability) built
fresh on main rather than on the stale `cursor/agent-mailboxes-*` branches.
**Next, in order:** (1) founder: `pnpm db:deploy`, `MAILBOX_SECRET_KEY`,
`MAIL_OAUTH_STATE_SECRET`, Google/Microsoft OAuth apps (Gmail scopes need Google
verification); (2) open every new screen signed in, then observe one real send, reply and
opt-out end to end; (3) counsel
reads the legal table and footer. Card 0020 lists the rest.

---

**Binding constraint right now:** _The product is correct, honest, billable, and
hardened (audits 2026-06-06 -> 09; PRs #19-#29) - and still **unfelt**. Nothing
has been observed running end to end, and the product has zero choreographed
moments. Current Vision score: 6/10 (idea 9, felt experience 4)._

**The cycle in flight: 0006 - The Four Moments** (`0006-the-four-moments.md`)

| # | Phase | Owner | Status |
|---|-------|-------|--------|
| 0 | **Reality Gate**: fund Explorium/Pipe0, set Upstash, run pgvector index, then run discover -> enrich -> news LIVE and record whether it feels like quiet leverage | **Founder** | BLOCKING |
| 1 | **Moment 1 - The First Run**: one sentence -> the CRM builds itself, live, in 60s | agents (Wave A) | SHIPPED (code): `/welcome` + streaming orchestrator, honest sample-degradation until Phase 0. Live observation owed. |
| 2 | **Moment 2 - The Pulse**: "While you were away, your agent added 14 companies..." | agents (Wave A) | SHIPPED (code): `User.lastSeenAt` + `computePulse` (agent-added entities, distinct enriched refs from CreditLedger, MonitorRun signals) rendered in the dashboard hero band; never an empty brag. Needs `prisma db push` + live observation. |
| 3 | **Moment 3 - Visible Trust**: provenance on every enriched field + the honest blank | agents (Wave B) | SHIPPED (code): `FieldProvenance` + `via Explorium, 3d ago` + re-verify endpoint. |
| 4 | **Moment 4 - The Handshake**: /connect page that listens and flips green on the first agent write (+ first live OAuth observation) | agents (Wave B) | after Wave A |
| 5 | **Gate out**: founder runs all four moments as one journey; subtraction holds; RECORD | Founder | last |

**Parallel cycle shipped: 0008 - Social channels** (`0008-social-channels.md`).
Social profiles on contacts (LinkedIn/X/Instagram/Facebook), find_socials
discovery with the accuracy rule intact, ContactSocialMessage + the unified
Conversations card, source attribution on agent-created leads, and the
2026-07-11 MCP audit remediation (3 P1s fixed). Owed: `pnpm prisma db push`
+ one live find_socials observation.

**Parallel cycle shipped: 0009 - Teams v1** (`0009-teams-v1.md`). Founder
approved the build; Clerk Orgs + synthetic workspace accounts, share-to-team
deep copy, workspace agent keys with Activity attribution, team plan $299/30d.
Owed: enable Organizations in Clerk + org webhook events + STRIPE_PRICE_TEAM,
then one live org round-trip (create, invite, switch, share, agent write).

**Parallel cycle shipped: 0007 - x402 agent payments** (`0007-x402-agent-payments.md`).
The CRM your agents run now lets the agents pay for it: USDC top-ups
(`/api/x402/topup`) and 30-day plan purchase (`/api/x402/subscribe`) over HTTP
402, env-gated to 501 until the treasury wallet + CDP keys are set. One live
mainnet settlement is owed to reality (the x402 sibling of Phase 0).

**Riskiest assumption under test:** _that the enrichment loop, observed live,
feels like quiet leverage. If it works but feels flat, we fix the loop before
choreographing it - chrome on a flat loop is the unforgivable spend._

**Standing debts (founder-side):** Stripe goes live (2026-06-12 migration off
Creem): create monthly Prices, set STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET /
STRIPE_PRICE_*, register /api/webhooks/stripe (checkout.session.completed,
invoice.paid, customer.subscription.deleted), run `pnpm prisma db push` ·
`/terms` needs a real SaaS ToS · prisma migrate deploy · DB unique
constraints (dedupe first) · Explorium top-up (currently 403ing in prod).

**Hard rule this cycle:** no new surfaces, providers, or tools. Moments, not
features. Radar/Field/Map/Skills stay demoted.

**DONE recent cycles:** rebrand + product marketing site (intelligence-first) ·
manifesto · 26-tool MCP server + OAuth (DCR/PKCE, redirect-validated) · billing
meter + Creem scaffolding + pricing w/ launch sale · CSV export + pagination ·
honest FAQ/About, agency pages deleted · 33 tests · five audits recorded ·
enrichment accuracy holes closed · Pipe0/logo/news fixed · creation guard +
rate limiting (durable w/ Upstash) · claims integrity restored (PRs #19-#29).
