# 0020 - The outbound loop: Scalar sends, reads replies, and never acts without a person

**Date:** 2026-12-09 · **Status:** SHIPPED (code), not yet observed live · **Owner:** the engineer (the human on every approval surface)

## The decision

The founder asked for everything Sellbird does that Scalar lacked
(`docs/product/sellbird-gap-analysis-2026-12-09.md`, 61 rows). The biggest gap
was that Scalar could not send an email at all. This cycle builds the whole
outbound loop and the surrounding channels, clean-room: Sellbird is AGPL-3.0
and Scalar is hosted, so its docs were read for behaviour only and no code,
prompt or skill text was copied.

**The posture, unchanged and now enforced in more places:** agents draft, read,
plan and may stop things. Only a person approves an email, sends, resumes
sending, turns on autopilot, activates a campaign, undoes an opt-out, confirms
signals or changes settings. Those are human-session REST routes, never MCP
tools. A new per-workspace kill switch refuses every agent call and logs every
call, allowed or refused.

### What shipped (by area)

- **Foundation:** 17 new tables (`prisma/schema.prisma`, block "Outbound
  loop"), per-tenant `OutreachSettings` (never new columns on `users`), AES-GCM
  secret box for inbox credentials and webhook secrets, MCP helpers moved to
  `src/lib/mcp/` so tool groups live in modules, the agent kill switch and call
  log on every MCP call (`src/lib/mcp/agent-access.ts`).
- **Send engine** (`src/lib/outreach/`): Gmail (OAuth), Microsoft 365 (Graph,
  PKCE) and SMTP/IMAP providers; several inboxes with per-inbox caps, warmup
  ramp and campaign limits; a global daily ceiling; office hours in the
  recipient's time zone (replies never held); a deterministic pre-send gate
  (merge tags, banned phrases, length, links, HTML, undeliverable or suppressed
  recipient, invisible characters, and the per-recipient legal verdict);
  autopilot review (foreign links or phones, money asks, 12+ words quoted from
  our own playbooks); exactly-once sending with an atomic claim and MAYBE_SENT
  never retried; follow-ups only after the prior step went out; bounce-rate auto
  pause; CAN-SPAM footer with a signed one-click unsubscribe (RFC 8058); logo
  signature; Open in Gmail and Mark as sent; domain readiness check. Breakup
  approval now queues a real email when an inbox is connected.
- **Replies:** inbox sync every 10 minutes (sending held, and named, when an
  inbox cannot be read); deterministic bounce, auto-reply, opt-out (seven
  languages, negation and quoted-text aware, with an audit trail and a
  human-only undo) and escalation rules before a fenced model intent;
  company-wide stop on any reply; booking detection to a Meeting; drafted
  answers that always wait for a person; signed handoff on an accepted offer;
  form leads from 13 form tools parsed without a model; awaiting-reply view.
- **Writing and campaigns:** style rules enforced in code (no dashes, no "!",
  no markdown, AI-tell phrases, word caps, one question, opening not about the
  sender) with one rewrite then drop; "no tip, no email"; site facts; offer
  design and preview; train product context from a website; a playbook library
  written in Scalar's voice plus custom playbooks; campaigns with enrollment
  rules (two per company, suppression, invalid email) and a 15-minute scheduler.
- **Prospecting:** per-address email status (verified, risky, guess, invalid,
  unknown) set by enrichment and a verify tool; free pattern inference from the
  company's own published addresses (never ambiguous, guesses never written to
  `Contact.email`); team-page people extraction under the accuracy rule; a
  free website signal catalog (ads tags, schema, stale blog, AI-crawler blocks,
  incumbent agency, YC/accelerator/funding from the company's own site, ATS
  hiring feeds) collected only after a person confirms them; cohort builder;
  deterministic fit score with reasons; CSV import that emails nobody;
  ready-to-send export; per-recipient legal guidance table; discovery estimate.
- **Channels:** signed webhooks (`lead.created`, `reply.received`,
  `meeting.booked`, `stage.changed`, `email.sent`, `opt_out.recorded`) with
  retries over 24 hours; consent-first texting over the operator's own Twilio
  (append-only consent, STOP, quiet hours, every text approved); brand mention
  monitoring (Hacker News, GDELT, Reddit, YouTube, web); social post drafts
  that never auto-post; meetings and a calendar feed; the Numbers API (series,
  found-to-won funnel, by campaign and inbox, credit usage); the connect
  handshake status with config snippets.
- **Screens (DESIGN.md, the inset-card shell):** a new Outreach nav section with
  Outbox (grouped queue, why-this-person first, approve/edit/reject, J/K/A/E/R
  keys, approve-all-that-pass), Conversations (needs you, replies, awaiting,
  intent and what Scalar read), Campaigns (list, detail, enrollments), Inbound
  (form leads, texts with consent, mentions, social drafts), Calendar (week and
  month) and Numbers (funnel, per-metric charts, by campaign and inbox, credits).
  The sending bar (pause, resume, autopilot behind a typed word, daily cap,
  office hours) sits on Outbox and a card on Home. Settings is now tabbed:
  general, inboxes, sending, offer, never-email, agent, webhooks, texting,
  signals, connections. Plus `/connect`, `/field/cohorts`, email and compliance
  on the contact page, fit, signals and find-people on the company page, and
  Import CSV and Export ready to send in the CRM menu.
- **Agent surface:** 55 new MCP tools (declared in the Admetos manifest and the
  MCP surface snapshot), 5 new Inngest functions, server instructions updated.

## The gates

| Gate | Verdict | Rung | Evidence |
|---|---|---|---|
| Desirable | PASS | reasoned | Founder asked for it directly. Without sending, "the CRM your agents run" stops at the most valuable step; every surface keeps the human-approves posture the product already stood on. |
| Feasible | PASS | tested | `tsc --noEmit`, eslint, `lint:arch` clean; 1,060 tests pass (about 330 new: gate, review, warmup, office hours incl. DST, claim logic, opt-outs in seven languages, bounce and auto-reply parsing, form parsing, style rules, step gating, enrollment filters, pattern inference, team pages, signal detectors, compliance table, webhook signatures and backoff, Twilio signatures, consent ordering, numbers math); the MCPJam check and Admetos conformance pass with the new tools. No provider has been run against a live account. |
| Deliverable | PASS | reasoned | One ops layer per area behind REST, MCP and the agent; every provider env-gated (501 when unset); one schema block applied with `pnpm db:deploy`. |
| Viable | PASS | reasoned | Every model call and paid lookup is metered (`email_draft`, `reply_ai`, `email_verify`, `mention_reply`, `offer_suggest`, `train_from_site`) and charged only on a usable result. Sending itself costs nothing beyond the operator's mailbox. |

**Tie-break:** none needed.

## Debts owed to reality

1. **Founder:** `pnpm db:deploy` for the new tables, then set `MAILBOX_SECRET_KEY`
   and `MAIL_OAUTH_STATE_SECRET`.
2. **Founder:** create the Google and Microsoft OAuth apps
   (`GOOGLE_MAIL_CLIENT_ID/SECRET`, `MICROSOFT_MAIL_CLIENT_ID/SECRET`). Gmail's
   send and read scopes are restricted: public use needs Google's OAuth
   verification and a security assessment. SMTP works without either.
3. **Observed, owed:** one real inbox connected, one email approved and sent,
   one reply classified, one opt-out honoured. Then the five-second check.
4. **Counsel:** the per-recipient legal table (`src/lib/prospecting/compliance-rules.ts`)
   and the footer are guidance, not legal advice; they need a lawyer's read before
   marketing claims rest on them.
5. **Observed, owed:** every new screen has been seen only on a preview with
   mocked data (screenshots at 1280 and 390, light and dark); none has been
   opened signed in against a real database.
6. **Not built:** warmup-provider status (no reliable API spec, not guessed);
   SMTP sends are not appended to the IMAP Sent folder; `SERP_RANK` and the
   other paid discovery-rank signals are cataloged but not collected.
