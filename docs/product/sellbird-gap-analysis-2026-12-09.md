# Sellbird gap analysis (2026-12-09)

> What Sellbird (github.com/ethanplusai/sellbird) does that Scalar does not.
> Status: built in code (Card 0020, 2026-12-09) except row 46 and the paid rank signals; not yet observed live. Owner: vision + the engineer.

## What was compared

- **Sellbird:** `main` @ `6b118c6` (v0.5.0, last merge 2026-12-04). That is the
  up-to-date branch: every newer commit is a CLA signature. Unmerged branches were
  checked too: `feat/grok-bot` and `feat/tray-notifications` add real work (listed
  at the end). `feat/engine-mailboxes`, `feat/sending-held-notice` and
  `codex/dashboard-access-fix` add nothing beyond main.
- **Scalar:** `origin/main` @ `76bbfc1` (2026-12-08, PR #112). The working branch
  was 82 commits behind and was fast-forwarded first. The three unmerged mailbox
  branches (`cursor/agent-mailboxes-fe1a`, `cursor/agent-mailboxes-outreach-2fed`,
  `cursor/scalar-outreach-mailboxes-7f5d`) are noted where they cover a gap.
- **Visual design:** `mosnin/apple-product` holds only a one-line README on every
  branch (`main` and this branch). There is no design to follow there yet.

## License constraint (read first)

Sellbird is **AGPL-3.0** (code from before 0.4 is MIT, see its `NOTICE`). Scalar is
a hosted service, and AGPL's network clause would require publishing Scalar's
source if Sellbird code were copied in. Treat Sellbird the way the Heading treats
Linki: **feature reference only, build clean-room in our own TypeScript**. Do not
copy code, prompts or skill files. Founder call if that changes.

## The one-line finding

Scalar is far ahead on data (discovery sources, enrichment, registries,
provenance, MCP surface, billing, teams, voice). Sellbird is a complete
**outbound loop**: send, read replies, honour opt-outs, hold anything risky, all
human-gated. **Scalar main cannot send an email at all**: `src/lib/agentmail.ts`
is read-only, and approving a breakup draft only logs it
(`src/lib/breakup-operations.ts`). Most of the gaps below follow from that.

---

## P0: the outbound loop (Scalar has none of it on main)

| # | Sellbird feature | Sellbird source | Scalar today |
|---|---|---|---|
| 1 | **Send email** from Gmail (OAuth), Microsoft 365 (Graph, PKCE) or SMTP/IMAP, behind one provider interface | `integrations/gmail.py`, `microsoft.py`, `smtp_mail.py`, `mail_provider.py` | None. Branches fe1a / 2fed / 7f5d send via AgentMail, SMTP or Bird, not Gmail/M365 OAuth |
| 2 | **Several sending inboxes**: pick the one with most room, per-inbox daily cap (30), per-inbox warmup ramp, limit an inbox to some campaigns, pause/resume/rename | `mailboxes.py`, `inbox_routes.py` | Branches only (fe1a, 2fed, 7f5d) |
| 3 | **Multi-step sequences**: configurable length, follow-ups only after the prior step actually went out, `follow_ups: false` | `agents/writer.py`, `agents/sender.py` | Branch 7f5d only (backend, no UI) |
| 4 | **Office hours in the recipient's time zone** (08:00-17:00 weekdays, from company location); replies never held | `send_window.py` | None, on main or any branch |
| 5 | **Global cap + warmup ramp** (`max_daily_sends`, start date, min days, daily increase) | `channels.email.warmup` | Branches only |
| 6 | **Deterministic pre-send gate** (no model): unfilled merge tags, banned phrases, subject > 90 chars, body > 220 words, more than one link, HTML, undeliverable status, recipient mismatch, DNC, invisible characters | `gate.py` | None (branch fe1a has a cold-email linter) |
| 7 | **Autopilot review**: an unapproved email is held if it links to a foreign domain, gives a foreign phone number, asks for money, or quotes 12+ words of our own prompts | `gate.autopilot_review` | None |
| 8 | **Outbox approval queue** for every outgoing email: J/K/A/E/R keys, Approve all, "why this person was picked", `approved_by` per row; turning autopilot on needs typing "autopilot", turning it off pulls unsent autopilot emails back | `sending_mode.py`, `web/app.js` | Only the breakup-draft queue on Home, which does not send |
| 9 | **Pause all sending** in one command, plus auto-pause when bounce rate > 5% after 10 sends | `sellbird sending pause` | None (only pause autopilot plans) |
| 10 | **Exactly-once sending**: atomic claim per email, "maybe sent" never retried | `agents/sender.py` | n/a (branch 2fed has an idempotent job queue) |
| 11 | **Send by hand**: "Open in Gmail" compose prefill + "Mark as sent" | dashboard | None |
| 12 | **Compliance footer**: CAN-SPAM postal address + opt-out line on cold email only; `List-Unsubscribe` header via send hooks | `send_hooks.py` | None (7f5d has an unsubscribe route, footer owed to counsel) |
| 13 | **Logo signature** (inline HTML, <= 100 KB) | `integrations/signature.py` | None |

## P0: replies and suppression

| # | Sellbird feature | Sellbird source | Scalar today |
|---|---|---|---|
| 14 | **Inbound mail ingestion** (Gmail history sync, Graph paging, IMAP), held sending + "Today" notice when an inbox can't be read | `integrations/*`, `inbox_cli.py` | None on main (AgentMail threads fetched on view only). Branches fe1a/2fed ingest |
| 15 | **Reply classification**: accepted_offer, interested, objection, not_interested, ooo, wrong_person, question, unsubscribe, escalate; drafts an answer for 5 of them | `agents/handler.py`, `prompts/handler.md` | None (fe1a classifies REPLY/BOUNCE/UNSUB/OOO/AUTO/WARMUP, no intents) |
| 16 | **Rule-based opt-out detection** in EN/HE/ES/FR (model for the rest), with an audit trail ("Why?" shows rule + matched words) and "Undo opt-out"; nothing in code can un-opt-out | `agents/handler.py` | None |
| 17 | **Escalation** on legal/spam words: no draft, handed to the human; Hand back / Close / Reopen | `agents/handler.py` | None |
| 18 | **Stop on reply company-wide**: a reply from anyone at a company stops the sequence for all of them | `agents/sender.py` | None (7f5d stops per enrollment) |
| 19 | **Bounce handling**: address marked invalid, queued sends cancelled | handler | Branches only |
| 20 | **Never-email list**: config domains + suppressions table, CSV, skipped already at discovery time | `compliance.do_not_contact`, `sellbird suppressions` | None on main (fe1a: `Contact.doNotContact`; 7f5d: `Suppression`) |
| 21 | **Booking detection**: "I booked a time" records the meeting and cancels follow-ups | handler | None |
| 22 | **Awaiting reply** view of sent threads with no answer | `/api/conversations?awaiting=1` | None |
| 23 | **Handoff**: an accepted_offer reply calls one tool on another system's MCP server | `handoff.py` | None (closest: `taskWebhookUrl`, Admetos events) |
| 24 | **Full-thread context** to the reply writer (~24k chars, quotes and our own footer stripped) | handler | n/a |

## P1: writing quality

| # | Sellbird feature | Sellbird source | Scalar today |
|---|---|---|---|
| 25 | **Hard style rules enforced in code**: no dashes, no "!", no markdown, no AI-tell phrases, word caps (60 first / 50 follow-up / 30 breakup / 120 reply), max one question, opening not about the sender; one rewrite then drop | `email_style.py` | None for emails (our no-dash rule is a repo copy rule only) |
| 26 | **"No tip, no email"**: write only when a grounded finding exists (`require_tip`), skip low fit (`min_write_score`), give up after 3 unusable drafts, `retry-writes` | `agents/writer.py` | None |
| 27 | **Site facts to the writer**: homepage findings become fact lines the email must be built on | `site_facts.py` | Partial: analyze-site / deep-report exist but nothing writes email from them |
| 28 | **Offer design**: suggest 4 offers, preview a sample email, save goal (book call / start trial / get reply) and booking method; booking instructions injected into replies | `offer.py`, `booking.py` | None (`productContext` free text only) |
| 29 | **Custom email shape** file that replaces the built-in structure | `writer.email_rules` | None |
| 30 | **Optional humanizer pass** (rewrite may grow by at most 2 words) | `humanize.py` | None |
| 31 | **Sales playbook library** used by agents: email frameworks (AIDA, PAS, BAB...), signal playbook, objection handling (LAARC), qualification (BANT, MEDDIC), offer strategy, account navigation, selling to startups, brand mentions, 6 social playbooks; user-editable | `skills/*.md` | 5 static tool skills (discover, enrich...), no sales playbooks, none user-authored |
| 32 | **Train from a website**: crawl the product site, write product knowledge + competitive intel | `trainer.py` | None (`productContext` typed by hand) |

## P1: prospecting gaps (Scalar is mostly ahead here)

Scalar already covers discovery (Tavily, Exa, Apify Maps, Bright Data, Explorium,
Pipe0, swarm), enrichment, registries (GLEIF / Companies House / EDGAR), tech
detection, and a finder + Bouncer waterfall. Missing pieces:

| # | Sellbird feature | Sellbird source | Scalar today |
|---|---|---|---|
| 33 | **Per-address email status** (verified / risky / guess / invalid) as a first-class field; only verified (and risky if allowed) ever sent to; standalone verify | `integrations/email_finder.py` | Only a `FieldProvenance` row from Bouncer; no status column, no verify tool/UI |
| 34 | **Free email-pattern inference** from addresses the site publishes (decodes Cloudflare/`[at]` obfuscation), never guess an address another named person could own | `email_finder.py` | None (paid finders only) |
| 35 | **Free team-page people extraction**: follows site nav to team/about pages, reads cards, "owned and operated by" sentences, schema.org founder; max 2 per company; generic-inbox fallback that greets "the team" | `collectors/people.py` | Partial: `spawn-contacts` / Apify contact extract, paid |
| 36 | **Website signal catalog (29 signals)** read for $0 with no model: SERP / local pack / maps rank, no website, unclaimed listing, reviews, incumbent agency, Google/Meta ads tags, no schema, no booking, page count, stale blog, blocks AI crawlers, YC / accelerator / funding (from the company's own site), hiring role + open roles from ATS, contact form, likely owner | `signals.py`, `collectors/profile.py` | Partial: `detect_tech`, Exa intent monitors. No ads/schema/blog/robots/rank signals |
| 37 | **Signals require confirmation** before anything is collected, each showing cost and how many companies carry it | `signals.py` | None |
| 38 | **Cohort builder**: must-have / exclude / numeric ranges (e.g. rank 11-30), CSV | `/api/cohort` | Partial: smart segments (vector match), no signal filters |
| 39 | **Public ATS feeds** (Greenhouse, Lever, Ashby, Workable) for hiring signals | `collectors/ats.py` | None |
| 40 | **Free OSM business discovery** + DataForSEO listings/SERP/maps with **spend estimate and hard $ cap** before a run | `collectors/discover.py` | Paid sources; credits meter but no per-run estimate/cap |
| 41 | **Fit score with visible reasons** (sector 20, decision maker 30, email status, hiring) | `fit.py` | LLM fit score, no breakdown |
| 42 | **CSV import** that checks each address and emails nobody | `importer.py` | None (export only) |
| 43 | **Sequencer-ready export** that excludes opted-out contacts | `export.py` | Plain CSV export |

## P1: compliance and deliverability

| # | Sellbird feature | Sellbird source | Scalar today |
|---|---|---|---|
| 44 | **Per-recipient legal check** across 14 sender countries (ok / consent needed / blocked / unknown, unknown retried) via Precleared | `integrations/precleared.py` | None |
| 45 | **Domain readiness check**: MX, SPF, DKIM, DMARC, domain age, blocklists, bounce rate, READY / NOT READY | `deliverability.py` | Branches only (fe1a/2fed DNS grading) |
| 46 | **Warmup status read** from a warmup provider (TrulyInbox) | `integrations/trulyinbox.py` | None |

## P2: inbound and other channels

| # | Sellbird feature | Sellbird source | Scalar today |
|---|---|---|---|
| 47 | **Form leads from email**: recognises 13 form tools (Typeform, Tally, Webflow...) without a model, creates a lead, drafts a first answer that always waits for approval | `form_mail.py`, `leads.py` | None (only Exa webhook and Admetos TellMe intake) |
| 48 | **Consent-first texting** on the user's Twilio: per-channel stored consent, append-only consent log, STOP opt-out, quiet hours 21:00-08:00, every text approved | `texting.py`, `consent.py` | None (we have voice via AgentPhone, no SMS) |
| 49 | **Brand mention monitoring**: HN, GDELT news, Reddit, YouTube, web; up to 25 terms; mention to lead / reply draft / note | `mentions.py` | None (Radar watches buying intent, not mentions) |
| 50 | **Social post drafting** from playbooks with per-platform limits, mark as posted (no auto-posting) | `social.py` | None (DM logging only) |
| 51 | **Signed outbound webhooks**: `lead.created`, `reply.received`, `meeting.booked`, `stage.changed`; HMAC, 7 retries over 24h, test ping, Events screen | `events.py` | Partial: single task webhook, Admetos outbox (signed) |
| 52 | **Calendar screen** (week/month) with meetings and scheduled sends; `meeting_record` | `web/app.js` | None (Sellbird has no calendar sync either) |

## P2: agent surface and app

| # | Sellbird feature | Sellbird source | Scalar today |
|---|---|---|---|
| 53 | **"What needs me?" answer cards** in Claude / Codex chats (MCP Apps `ui://` cards: Today, Needs you, campaign report) that open the app in the side panel already signed in (one-use code) | `mcp_cards.py`, `web/card.html` | None |
| 54 | **Agent route allowlist**: the agent's key can never approve, send, resume, confirm signals, start discovery, change settings or buy | `agent_policy.py` | Partial: human-only approvals for autopilot + breakups; OAuth scopes; no per-key scopes, and agents can `buy_credits` |
| 55 | **Agent call log + kill switch**: every call (allowed or refused) logged; one switch cuts the agent off and signs out panes; only the human turns it back on | Set up > Agent | None (revoke a key, Activity attribution only) |
| 56 | **One-command connect** to Claude Code, Claude desktop and Codex with backup and verify; Connect / Reconnect / Remove rows in settings | `connect.py`, `mcp_install.py` | None (Moment 4 `/connect` unbuilt; branch 2fed has a draft) |
| 57 | **Numbers page**: range + campaign filters, line chart, found-to-meeting funnel, breakdown by campaign or inbox, model usage | `web/app.js` | None (pipeline_metrics, Pulse, variant stats only) |
| 58 | **Today page**: agent report sentence, four headline figures with sparklines, Finish setting up, Needs you | `web/app.js` | Partial: bento Home has Pulse + Needs you counts |
| 59 | **Prompt-injection fencing**: replies, scraped pages, form fields, mentions wrapped in a fence the text cannot close | `untrusted.py` | Soft only (tool descriptions say "data, not instructions") |
| 60 | **Remote MCP over HTTP with a tunnel** and a Grok bot integration | branch `feat/grok-bot` | n/a: Scalar is already hosted over HTTP MCP + OAuth |
| 61 | **Menu-bar/tray app** with badge counts and per-reply notifications; autostart | `desktop/`, branch `feat/tray-notifications` | PWA only |

## Not worth porting

- Local-only plumbing: subscription-quota throttling of the Claude CLI
  (`quota.py`), home-folder resolution, Harvey migration, Docker, Windows UTF-8.
- Instantly legacy integration and LinkedIn Playwright automation (off by default
  in Sellbird; our LinkedIn path is the separate Linki founder call).
- Sellbird's per-workspace extension entry points: Scalar is multi-tenant already.

## Overlap with goals already on the Heading

Heading goals 2 (Mautic: segments, DNC, bounces, tracking) and 3 (Warmbly:
campaigns, unified inbox, warmup, deliverability) already cover items 1-5, 9,
14, 19-20, 45. The three cursor mailbox branches are the starting point but fork
from 2026-09-17, conflict with main (schema, MCP route, Inngest, shell) and with
each other, and all claim Gate Card number 0015. Sellbird adds what none of them
have: **send windows (4), the deterministic gate and autopilot review (6-7), reply
intents with multilingual opt-outs and escalation (15-17), company-wide stop on
reply (18), coded style rules (25-26), offer design (28), per-recipient legal
check (44), MCP answer cards (53) and the agent kill switch (55).**

## Founder calls owed

1. **License:** confirm clean-room only (recommended), given AGPL-3.0.
2. **Which mailbox branch to build on** (fe1a: most complete mail product; 2fed:
   safety + Cloudflare Workers; 7f5d: sequences + suppression), or a fresh merge
   of the three onto current main.
3. **Gmail/M365 OAuth** sending from the user's own mailbox vs. provisioned
   mailboxes only (Sellbird's model is the user's own mailbox).
4. **Visual design source:** `mosnin/apple-product` is empty; the design to follow
   is not in it yet.
