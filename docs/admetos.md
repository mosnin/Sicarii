# Sign in with Admetos

Admetos is the one account across the Admetos family of products. Scalar is a
standard OpenID Connect relying party of it (app id `scalar`).

## Turning it on

Set all three, then redeploy:

| Variable | Value |
|---|---|
| `ADMETOS_ISSUER` | The issuer URL. Must equal the discovery document's `issuer`. |
| `ADMETOS_CLIENT_ID` | Scalar's web client id. |
| `ADMETOS_CLIENT_SECRET` | Its secret. Also the root of the session and flow cookie keys (HMAC-derived, one label per purpose), so rotating it signs everyone out. |

`NEXT_PUBLIC_APP_URL` must be the public origin (`https://www.tryscalar.xyz`): the
redirect URI sent to Admetos is built from it. The client is registered from
`public/.well-known/admetos-app.json`: redirect
`/api/auth/admetos/callback`, post-logout `/`, back-channel logout
`/api/auth/admetos/backchannel-logout`, and the MCP endpoint `/api/mcp/mcp`.

Review the [release gates](blueprint/README.md) before applying migrations. Sign-in requires `admetos_identities`,
`admetos_workspaces`, `admetos_sessions`, `admetos_logout_tokens`. Test on a restored copy of the actual database first.

Missing configuration closes the dashboard. Public pages remain available. Clerk can only support migration of existing records.

With all three set, Admetos is the only sign-in:

- `/sign-in` shows one action, "Continue with Admetos". `/sign-up` redirects to
  `/sign-in`.
- `getAuthContext` (`src/lib/auth-utils.ts`), the one place every page, route
  and the OAuth consent screen ask "who is this", reads only the Admetos
  session. A Clerk session is not consulted, so a Clerk session opened before
  the switch opens nothing. The proxy (`src/proxy.ts`) checks the session
  cookie's signature; the database check (not revoked, not expired, still a
  member) happens in `getAuthContext`.
- The shell shows the workspace name and "Sign out" instead of Clerk's
  organization switcher and user button.

Agent API keys, the MCP server and Scalar's own OAuth server are unaffected.

## The flow

`/api/auth/admetos/login` runs the authorization code flow with PKCE S256,
`state` and `nonce` (held in a signed, 10 minute, path-scoped cookie), asks for
`openid profile email org:read`, and sends `resource=urn:admetos:app:scalar`
(RFC 8707) on both the authorization and the token request. The callback
verifies (`src/lib/admetos/tokens.ts`):

- discovery names the configured issuer exactly; keys come from its `jwks_uri`;
- both tokens are ES256 against that JWKS, with `iss` the issuer;
- the ID token: `aud` the client id (`azp` when there are several), `nonce`,
  a subject, an email;
- the access token: `typ: at+jwt`, `aud` `urn:admetos:app:scalar`, exactly one
  well-formed `org`;
- both tokens name the same subject.

## Accounts

Admetos accounts are keyed by (issuer, `sub`) in `admetos_identities`, never by
email.

- On a subject's first sign-in, and only then, it is linked to the existing
  human row with the same email (case-insensitive) when the ID token says
  `email_verified: true`. Later sign-ins resolve by subject, so an email change
  at Admetos neither moves nor breaks the link.
- `email_verified` false or absent on a first sign-in: refused.
- Two human rows with that email: refused.
- A row already linked to a different subject: refused ("This Scalar account
  is linked to a different Admetos account.").
- A new subject receives a human record. An organization has a separate workspace.
  New workspaces start with 200 local credits unless shared billing is enabled
  for new installations. In shared mode only the organization wallet funds work.

Scalar copies a user's email from Clerk without checking that Clerk verified
it, so an account may have been registered under someone else's address. With
Admetos on, Clerk sessions are not accepted at all, and when linking, Scalar
asks Clerk whether that Clerk user verified the address. If not (or Clerk
cannot be reached), linking revokes the account's API keys and OAuth grants,
the credentials a registrant could otherwise carry into the account the
mailbox owner just claimed.

## Organizations

The access token's `org` is a team workspace (decision 0009): a workspace
`users` row mapped by (issuer, org id) in `admetos_workspaces`, created on the
org's first sign-in on the free plan. On every sign-in the workspace name
follows the token and the `team_members` role is set from it (`owner` and
`admin` are `admin`, `member` is `member`), so a demotion at Admetos is a
demotion here. A session is scoped to the one workspace its token named;
switching orgs means signing in again. For the same reason the OAuth consent
screen offers only the person's own account and that workspace: other
`team_members` rows are a mirror of older sign-ins that a removal at Admetos
never reaches.

## Sessions and logout

A session is a row in `admetos_sessions` (with the Admetos `sid`) plus an
httpOnly HS256 cookie naming it, valid 7 days. Sign-out (`POST
/api/auth/admetos/logout`) revokes the row, clears the cookie, and continues
to the issuer's `end_session_endpoint`.

`POST /api/auth/admetos/backchannel-logout` takes a `logout_token`, verifies
its signature, `iss`, `aud`, `typ` (`logout+jwt` when present), the `events`
claim, the absence of `nonce`, a `jti`, a target, and freshness (5 minutes).
In one transaction it records the `jti` (a replay is refused with 400) and
revokes the sessions matching `sid`, or every session of `sub`. Records older
than the acceptance window are pruned on the next delivery.

## Records in the shared model

Every Scalar record has one name outside Scalar,
`urn:admetos:scalar:<kind>:<id>`, and the manifest's `objects` say what each
noun is in the Admetos model (`src/lib/admetos/objects.ts`, `SCALAR_OBJECTS`):

| Kind | Is | Opens at |
|---|---|---|
| contact | person | `/crm/{id}` |
| company (an entity) | organization | `/crm/entity/{id}` |
| deal (a pipeline entry) | work | `/o/deal/{id}`, which resolves to the contact's page for the account that owns it (404 for anyone else) |
| conversation | thread | `/crm/{id}#conversations`: one merged email and social thread per contact, so its id is the contact's id |

Scalar owns organizations: a contact's person card points at its company with
`organization: {urn, is: "organization", title}` and links `part_of` it.
Cards carry only what the workspace already sees on the record (name, email,
company); notes, phone, socials and enrichment never leave Scalar.

## Events

Off unless `ADMETOS_EVENTS_URL` is set beside the three sign-in variables.
Then, for accounts that are a workspace mapped to an Admetos org (personal
accounts never publish), Scalar publishes:

| Type | When | `data` |
|---|---|---|
| `com.admetos.scalar.contact.created` | a contact is added (REST, MCP, the agent, a TellMe response, a team share, a radar discovery, a company's spawn-contacts, site analysis or deep report) | `object` (person card), `links` |
| `com.admetos.scalar.contact.updated` | its name, email, company or company link changed | same |
| `com.admetos.scalar.deal.updated` | import, creation or edit of an open opportunity | Work card, primary buyer reference and revision. No amounts or message text. |
| `com.admetos.scalar.deal.deleted` | removal of a deal, its pipeline or its primary contact | Retires the Graph card. Does not reverse revenue. |
| `com.admetos.scalar.deal.corrected` / `deal.reopened` | correction to a closed amount or return to an open stage | Updated outcome revision. Reopening clears the recognized amount. |
| `com.admetos.scalar.response.attributed` / `opportunity.reviewed` | matched response with attribution permission or a human review linked to it | Receipt and purpose, with decision and revision on review. Neither grants outreach. |
| `com.admetos.scalar.deal.won` / `deal.lost` | a pipeline entry moves into WON or LOST | `object` (work card), `links` (`about` the contact and its company), `amount` (integer minor units) and `currency` (ISO 4217), both null when no value is recorded |

| `com.admetos.scalar.signal.detected` | a signal is attached to a contact or company (see Signals below) | `object` and `links` of the record it is about (the subject is that record's URN), `signal` (`id`, `kind`, `title`, `source`, `score`, `observedAt`, `verifiedAt`) |

The opportunity identifier is the pipeline entry ID. Existing imports
deduplicate by pipeline, contact and the default purchase key. Field creates
a second purchase with a new UUID. Reuse that UUID to retry a request.
Each committee save requires the revision the operator actually saw. Graph
links persist, so only the primary buyer is attached to the deal there.

The read tools `get_opportunity_review` and `get_opportunity_committee` take
an `entryId`. The first returns the latest human decision, blocking flags
and up to 25 message references. The second returns at most 20 revisions.
A missing person is omitted. Use `pipeline_forecast` with a `pipelineId`
to inspect the dated review queue and eligible bookings by currency.
A null estimate means insufficient evidence. Never infer channel permission
from a forecast, review, committee role or attribution grant.

The example in `docs/product/opportunity-resident.json` is an offline
definition. Its model route is a placeholder. It grants no permissions,
has no activation step and performs no customer communication. The review
tool returns the pipeline ID and a deterministic internal recommendation
to evaluate against the proposed agent. The human decision remains separate.
A proposed budget is an upper bound for testing and does not authorize spend.

Existing deals appear on the next edit. Before enabling a new integration,
verify the reader scope, manifest version and installation in a test org.
An organization teardown or direct database maintenance requires separate
Graph reconciliation. Use a reopening or value correction for revenue changes.

A deal's value is set with `amount` and `currency` together on
`PATCH /api/pipelines/<id>/entries` or the `update_pipeline_entry` MCP tool.

Delivery follows Admetos ADR 0060. A write and its outbox row commit in one
Prisma transaction (`withEvents` in `src/lib/admetos/outbox.ts`), so a crash
can never keep a contact or a deal change whose event is lost; if the outbox
write fails, the change rolls back. A request never waits on the bus. The
`drain-admetos-outbox` Inngest job publishes every minute with a per-org
machine token (client credentials, `resource=urn:admetos:events`,
`scope=events:publish`, cached until 30 seconds before expiry). Each row is
claimed with a conditional update (an 11 minute lease) before its attempt, so
two drains never send it at once. The bus's answer is read with the
contract's verdict (`src/lib/admetos/delivery.ts`): network failures, 401,
408, 409, 425, 5xx and rate limits are retried after 30 seconds, doubling up
to an hour, for eight attempts; 400, 403, 404, 422 (`hop_limit`, `cycle`) and
429 `unlinked_budget` are final at once. What the drain gives up on stays in
the table as a dead letter (`droppedAt`, with the last error and the trace
logged once) for 30 days, as do published rows. An operator lists dead
letters with `GET /api/cron/admetos-dead-letters` and sends one again with
`POST` `{ "id": "<event id>" }`, both behind `Authorization: Bearer
$CRON_SECRET`. Envelope ids are deterministic in the record and the change,
so a retry or a second write of the same change is one event, and each
envelope carries an `idempotencykey` derived from its type, record and id, so
every attempt sends the same key and the bus stores one event per key
(Admetos ADR 0024).

An event Scalar publishes because of an event it consumed carries that event's
chain, so the bus can count hops and refuse cycles: `causationid` is the
consumed event's id, `correlationid` is its `correlationid` (or its id when it
started the chain), and `hopcount` is its `hopcount` plus one (`chainFrom` in
`objects.ts`). A contact made or merged from a TellMe response carries the
response event this way, from the webhook (`inbound.ts`) through
`applyInboundEvent` to `contactEnvelope` and the outbox. Contact and deal
writes by people and agents start a chain and carry none of the three;
Accounts member events publish nothing.
Writes that touch many contacts (bulk enrichment, a discovery run) queue one
event per changed contact in one statement (`enqueueContactEvents`).

Every envelope carries `traceparent` (W3C trace context): a child span of the
request that made the change when it arrived with one (MCP, the Admetos
webhook, the sign-in callback, back-channel logout), otherwise a new trace.
Every call Scalar makes to Admetos (token endpoint, discovery, key set, the
bus, subscriptions) sends a `traceparent` header the same way
(`src/lib/admetos/trace.ts`); publishing an outbox row runs in that row's
trace. Each bus call logs one line, `[admetos] <METHOD> <path> trace=<id> ->
<status>`, and Admetos failure lines name the trace too.

### Corrections (Admetos ADR 0056)

A person fixing by hand a field an Admetos agent enriched is an override of
that agent's work, published as `com.admetos.scalar.claim.graded` with the
verdict `refuted` (`src/lib/admetos/corrections.ts`). The MCP route runs an
Admetos agent's tool call (`admetos:agt_...`) inside `withActingAgent`, and
`recordProvenance` stores the agent on the field (`field_provenance.agent_id`).
A contact or company `PATCH` by a signed-in person then counts as a correction
when a field it changed still held the agent's value and the agent wrote it
within 30 days. The claim id is
`urn:admetos:scalar:claim:correction.override.<contact|company>.<id>`, the
statement is fixed ("The agent's enrichment stands"), and the grader is the
person's Admetos subject (`usr_...`, read from their live `admetos_identities`
row for the configured issuer, never from the request), else
`urn:admetos:scalar:member:<id>`, so a person signed in with Clerk is named as
Scalar's own member (ADR 0061). The first
correction stamps `enrichment_corrected_at` and queues the event in one
transaction, so a record is corrected once. Neither the field nor any value
leaves Scalar. `/o/claim/<id>` opens the record for its owner.

There is no CSV import in Scalar (only CSV export), so it has no event to send.
Autopilot runs create companies and spend on enrichment, not contacts; a
company is not an event Scalar publishes.

## Glove demos and CRM continuity

Glove workspace administrators can connect the two products through their
Admetos organization. Scalar retains ownership of the contact, opportunity,
pipeline, research budget and outreach policy. Glove owns the demo room,
presenter and call consent. There is no shared database credential.

Scalar subscribes to `com.admetos.glove.crm.activity` in addition to the
lifecycle and TellMe subscriptions below. The signed delivery must name the
active workspace and the exact subscription filter. The source is
`adm://glove`, the purpose is `crm_continuity_v1`, and the subject is a
Glove prospect or demo URN. Ordinary demo and prospect events are ignored.

* A reviewed prospect with a complete work identity can create a contact.
  An automatic link requires an existing contact. Scalar normalizes name,
  company and work address, checks the organization-bound digest, and
  refuses ambiguous or contradictory records. Existing profile fields,
  opportunity status and campaign membership are preserved.
* Contact creation or linking queues a Scalar contact event with the
  Glove prospect reference and the cause of the change. A signed retry
  cannot create another contact.
* A linked booking, schedule change, cancellation or completed demo
  contributes a note to the matching contact. The note contains only the
  event and scheduled start. A newer source revision takes precedence
  over a delayed booking event. The original Glove demo is a typed link.
* No CRM event enrolls a contact in a campaign, grants phone consent,
  schedules outreach, or contains phone numbers, meeting credentials,
  recordings, transcripts or private notes.

The delivery handler takes a shared lock on the active workspace inside a
serializable transaction. Removal and delivery cannot pass each other
between authorization and commit. Receipts, links, contact writes, notes
and any contact outbox entry share that transaction.

Run `pnpm exec vitest run tests/admetos-glove.test.ts`. A two-repository
integration exercise lives in Glove at `scripts/simulations/scalar.mjs`.
It uses an isolated PostgreSQL socket, a disposable database named
`glove_test` with this repository's SQL schema, and synthetic records.

### Phone withdrawals and vetoes

Set the server secret `SCALAR_GLOVE_BINDINGS` to a JSON object keyed by
Admetos organization ID. Each value has an exact HTTPS `issuer` origin
and a unique random `key` of at least 32 bytes shared with that
organization's Scalar route in the Glove phone worker. The default is
off. Keep keys separate from registry, event bus and session keys.

`POST /api/webhooks/glove` accepts the signed `scalar-v1` protocol
documented with Glove's screening worker. The 8 KiB endpoint verifies a
purpose-specific HMAC and a 30 second clock window. It accepts only
`check` and `suppress`. No call can originate here. A fresh workspace
binding is required in a serializable transaction for either operation.

* A withdrawal upserts the active PHONE suppression. Duplicate requests
  have the same effect. The worker also retains its own block. No grant,
  campaign, lead or recording is created.
* A check reports a veto for withdrawal, unresolved identity ambiguity
  on a shared number, outreach opt-outs and excess attempts. It counts
  outbound calls across the workspace, including historical NANP
  formats. The signed result expires in 45 seconds. Clearing this check
  supplies no legal authority to call.
* Contact links require the separately requested work identity digest,
  a single matching international number and work email, and consistent
  name and company evidence. A plain check returns no contact reference.
* Bound workspaces must use Glove for calls. Direct AgentPhone requests
  through Scalar's CRM operations are refused there. Other accounts
  also check the actual destination against the never-contact list.

Run `pnpm exec vitest run tests/admetos-glove-phone.test.ts` and the
Glove PostgreSQL exercise before enabling a binding. Disable dialing and
drain outstanding withdrawals before rotating a key or removing a route.

## Consuming TellMe responses

With `ADMETOS_WEBHOOK_SECRET_KEY` (32 bytes, base64) also set, Scalar
subscribes to `com.admetos.tellme.response.submitted`, Accounts'
`member.removed`, `member.role_changed`, `person.erased`,
`installation.removed`, `organization.deleted` and `agent.revoked`, and
Govern's `agent.status_changed` and `agent.deleted`, and Accounts'
`signing_key.retired` (below) for every mapped org. The manifest's
`events.subscribes` declares all filters, including Glove (the bus grants a
subscription only for a type it names), and the subscriptions themselves are
created through the bus API (`events:subscribe`). The daily `ensure-admetos-subscriptions` job
seals each signing secret once (AES-256-GCM, additional data `<org>/<subscription>`).
It preserves subscriptions that are paused, disabled or ambiguous for operator
review. It records a replacement before retiring an active duplicate or a
previous destination, and checks lag before cleanup. Run the job from the
Inngest dashboard to connect a new workspace. Use the read-only
[workspace checks](operations/connections.md) before and after intervention.

`POST /api/webhooks/admetos` answers 404 when consuming is off
(verification and dispatch in `src/lib/admetos/inbound.ts`). It verifies
`admetos-signature` against that org's secrets (HMAC-SHA256 over `t.body`,
constant time, 5-minute window; every refusal is 401), then applies the event
in one transaction that records `(org, event id)` first, so a redelivery is a
no-op.

TellMe includes a `respondent` block ({email, name?, company?}) only when the
form allows sharing with connected apps and the respondent agreed. Without it,
nothing happens. With it, under the enrichment accuracy rule:

- Candidates are the account's contacts with that email, case-insensitive. A
  name is never looked up on its own.
- A candidate fits when nothing on record contradicts the respondent: names
  equal ignoring case, accents and punctuation, companies equal ignoring
  suffixes such as Inc or GmbH. A missing value is not a contradiction.
- Exactly one fit: fill only its empty fields, never overwrite. Zero or
  several: create a new contact (source `tellme`). A duplicate can be merged
  later; a stranger's answers on someone else's record cannot be taken back.
- The contact gets a `from` link to the response (`admetos_links`, unique per
  account and response URN), so the same response never makes a second
  contact even under a new event id. The contact page shows "From: <response
  title>", opened through the Admetos resolver (`<issuer>/l/<urn>`), never a
  TellMe URL.

## Members leaving an org, uninstalls and stopped agents

A membership mirrored from a sign-in would otherwise outlive the person's
place in the org, since a removed person never signs in again. In the
workspace mapped to the event's org (`src/lib/admetos/members.ts`), with the
person resolved by (issuer, `data.userId`) in `admetos_identities`, never by
email:

- `com.admetos.accounts.member.removed`: the `team_members` row is deleted,
  their Admetos sessions there are revoked, and the OAuth grants they approved
  for that workspace are revoked with every token and code they issued.
  Admetos bearer tokens hold no row: each request checks the membership this
  removes. Contacts, deals, activity and the workspace's API keys stay; they
  belong to the workspace.
- `com.admetos.accounts.member.role_changed`: an existing membership takes
  the role a sign-in would set (`owner` and `admin` are `admin`). It never
  adds a membership. The bus numbers each org's events per subject
  (`subjectseq`, ADR 0024), and Scalar keeps the subject and number with the
  `(org, event id)` row: a role change older than an event already applied
  for the same person is recorded as stale and changes nothing, so changes
  delivered out of order end where they would in order. Removal and erasure
  always apply.
- Membership versions: Accounts stamps `membershipVersion` on
  `member.removed`, `member.role_changed` and `person.erased`, and on the
  `org` claim of every person token. Scalar keeps the newest version it
  applied per (issuer, org, person) in `admetos_membership_marks`, which
  outlives the membership and the workspace, and applies nothing older: a
  removal or role change older than one already applied (or unstamped after
  a stamped one) is recorded as stale, also when no workspace stands for the
  org yet; a sign-in with a token minted before it is refused with
  `membership_stale` and changes nothing; a bearer token like it is refused
  with `403 stale_membership`. An erasure applies whatever its version.
- `com.admetos.accounts.person.erased` (the person deleted their Admetos
  account; sent in every workspace they were in): everything `member.removed`
  does, so an erasure that arrives first still ends access; the workspace's
  activity they authored reads "Former member"; and Scalar's copy of the
  person is anonymised: first and last name, photo and email on their users
  row, and the email on the identity link, are cleared (the first name
  reads "Former member"), their personal account's API keys and OAuth grants
  are revoked, and its chats with the agent and its memory chunks (the
  embeddings recalled from them) are deleted. The (issuer, subject) link
  stays, ids only, so the events of their other workspaces still resolve, and
  is marked erased (`erasedAt`) by the first of them: sign-in refuses the
  subject and never fills the users row in again, and an Admetos bearer token
  for it is refused in every workspace. With no email on record, a later
  sign-in with the same address is a new person. Their personal account's CRM
  records are kept, unreachable; deleting them is not automatic.
- `com.admetos.accounts.installation.removed` (only with `appId` `scalar`)
  and `com.admetos.accounts.organization.deleted`: every Admetos session in
  the workspace is revoked and the org's mapping is marked ended
  (`admetos_workspaces.endedAt`), so no Admetos bearer token, a person's or an
  agent's, speaks for the workspace. A later sign-in naming the org clears
  the mark. Scalar also pauses direct workspace connections while the mapping
  is ended. Existing approvals stay stored until revoked or expired. See the
  [direct connection lifecycle](OAUTH.md#what-happens-when-access-changes).
  A deleted org also loses its `team_members` rows, with the OAuth
  grants they approved for the workspace and every token and code those
  issued. The workspace's records and its own API keys stay.
- `com.admetos.accounts.agent.revoked`, and Govern's
  `com.admetos.govern.agent.deleted` and `agent.status_changed` to anything
  but `active`: the agent is blocked in the workspace
  (`admetos_agent_blocks`). Agent tokens are not stored, so every request
  checks the block and a stopped agent is refused at once rather than when its
  token expires. Govern reporting the agent `active` again lifts only a block
  its own status placed, never a revocation or a deletion. A change Govern
  names by DID rather than `agt_` id, or a Govern event from another source,
  is acknowledged and ignored.

- `com.admetos.accounts.signing_key.retired` (ADR 0028: an operator retired
  a signing key that may be stolen): its payload is `{kid}` alone, with no
  `data.org`, so the signature against the org's subscription is what makes
  it trusted. Scalar records the kid in `admetos_retired_keys`, which every
  instance reads before trusting a kid, so it is refused at once for every
  Admetos token (ID, logout and bearer) on every instance, not only the one
  the event reached; that instance also drops its cached key sets. Without the event, a key
  the issuer stops publishing stops verifying within two minutes: the cached
  key set is never older than that (jose's default is ten), and a kid it does
  not hold refetches it at once, at most every 30 seconds.

A payload whose `data.org` differs from the envelope's org, an unknown role,
or a person who never signed in to Scalar is acknowledged and ignored. Each
event is applied in one transaction with its `(org, event id)` row, whose
`outcome` is the audit record of what changed (ids and counts only), so a
redelivery is a no-op.

## MCP and API with Admetos tokens

`/api/mcp` and the x402 purchase routes accept an Admetos access token as the
bearer (`src/lib/admetos/bearer.ts`), beside Scalar's own API keys and OAuth
tokens. This is how a member's AI client reaches Scalar through the Admetos
MCP gateway, and how an agent Govern verified calls Scalar in its own name.
The manifest declares `context:read` and `context:write`, and
`auth.agents.scopes` the same two.

The token is verified offline against the issuer's keys: ES256, `iss`, `aud`
`urn:admetos:app:scalar`, header `typ: at+jwt`, `exp` (30 seconds of clock
tolerance), `iat`, and a lifetime of at most 5 minutes. Refused: the gateway's
own audience `urn:admetos:mcp`, a machine token (`org.role` app), a delegated
token (`act`), and an agent token that is not well formed (`sub` must be
`agent:<agent.id>`, `org.role` agent, one audience, no `sid`). A JWT from any
other issuer falls through to Scalar's own credentials.

Nothing is provisioned on the way in. A person must have signed in to Scalar
with Admetos once, the token's org must already be a workspace, and they must
be a member of it; otherwise the request is unauthorized. They act in that
workspace as themselves (Activity names them). An agent needs only the mapped
workspace and is named in Activity by its Govern name.

What a caller may do is the lesser of two answers:

- Role: Scalar's membership role and the token's org role, admin only when
  both say so. Every tool in the billing area requires a human admin role
  for human callers. Agent calls must satisfy the gateway decision, local
  spending switch, installation grants and provider budget.
- Scope: read tools need `context:read` or `context:write`; every tool that
  writes, spends credits or calls a paid provider needs `context:write`. A
  tool not on the read list is treated as a write. A token granting neither
  context scope is refused outright (403 `insufficient_scope`), on the MCP
  endpoint and the purchase routes alike.

Every tool is declared, with what it does, in `src/lib/admetos/mcp-tools.ts`:
`read` changes nothing, `write` changes records and can be changed back,
`destructive` deletes for good, `external` reaches outside Scalar (a paid
provider, a call, a payment). The 31 tools that can spend money, including
conditional lookups and drafting, declare the `billing` area, so the
gateway asks a person before an agent spends. The manifest's `mcp.tools` is that list, field for field, so
the Admetos gateway can apply its policy (ADR 0025) without trusting the
caller, and the MCP route takes its read list and its admin only billing
tools from the same declaration.

## Wallet and settlement

See [the transfer and recovery procedure](operations/shared-wallet.md). With
`ADMETOS_BILLING_URL` configured, Scalar uses separate org-bound machine
tokens for `urn:admetos:billing`. Require `wallet:read` for balances and
funding challenges and `wallet:charge` for holds, settlement and approved
imports. A shared organization cannot use a local balance on a billing error.
A Treg charge settles inside Research. Use its original receipt.

## Signals

A signal is a dated fact about a contact or company that says now is a good
time: a job change, funding, hiring, tech stack, intent, a reply or a meeting
(`Signal` in `prisma/schema.prisma`; `src/lib/signals/`). Each one names
where it came from (an Admetos URN or an https URL), a score (the kind's
weight halved every 30 days), when it happened and when Scalar checked it.
`detect_signals` (MCP) runs three detectors, each behind a port with an
offline fake in `tests/signals.test.ts`:

- **Scalar's own data:** inbound email and social messages, completed calls
  of a minute or more. Pipeline edits are seller activity and do not generate intent.
- **The Admetos Graph** (Admetos ADR 0067): `GET /v1/graph/nodes/:urn` and
  `/v1/graph/neighbours`, keyed by the record's own URN, with a per-org
  machine token for `scope=events:read`. A job change is a record joined to
  the contact by `same_as` with the same full name and another organization;
  meetings and intent come from the record's neighbours. `/v1/graph/search`
  is not used: it matches card titles only, which would be a lookup by
  display name. Off unless the bus is configured
  and the workspace is linked to an org; an org that installed Scalar before
  `events:read` was requested has to grant it.
- **The enrichment provider** (Explorium, `EXPLORIUM_API_KEY`): funding and
  tech stack for a company with a domain, kept only when the provider names
  the same company at the same domain. Charged as one company aspect, and only
  when a signal was attached.

The accuracy rule holds throughout: a candidate that cannot be tied to the
record by name AND company or domain is dropped, never attached. Signals are
deduplicated per detector and source, so running detection twice attaches
nothing new and publishes nothing new.

## Research and the tool catalog

Admetos research (Admetos ADR 0033) gives the Scalar agent and the MCP
endpoint web research with sources and read-only tools from the shared tool
catalog: `research_web`, `research_start`, `research_get`, `catalog_search`,
`catalog_describe` and `catalog_call`. The in-app agent and the MCP route both
go through `src/lib/research-operations.ts`; the HTTP client is
`src/lib/admetos/research.ts`.

- Scalar calls research with its own machine token for the workspace's org:
  audience `urn:admetos:research`, scopes `research:read research:run
  catalog:call`, cached apart from the bus tokens.
- Research charges the org's Admetos wallet and returns a receipt with every
  answer, so these tools never touch Scalar's credits. The three that spend
  (`research_web`, `research_start`, `catalog_call`) are declared in the
  `billing` area (see above).
- The tools only read. Results are web content; the agent is told to treat
  them as data and to save nothing that does not match the person's name AND
  company or domain (the enrichment accuracy rule).
- Inert unless `RESEARCH_URL`, `ADMETOS_ISSUER`, `ADMETOS_CLIENT_ID` and
  `ADMETOS_CLIENT_SECRET` are set, and only for workspaces linked to an org.
- The manifest requests `research:read`, `research:run` and `catalog:call`,
  so an org that installs Scalar grants them at install. An org that installed
  Scalar before they were requested has not granted them; until it does, a
  call answers that Scalar is not installed with research.

## Tests

`tests/admetos.test.ts` and `tests/admetos-auth-context.test.ts` run offline:
a fake issuer (`tests/admetos-fakes.ts`) signs with a local ES256 key and
serves discovery and a token endpoint that checks the PKCE verifier, redirect
URI and resource; an in-memory database stands in for Prisma.
`tests/admetos-bearer.test.ts` covers bearer tokens (every refusal, the role
and scope rules), trace context and batched contact events.

`tests/admetos-members.test.ts` runs member events through the webhook's
verification: a signed removal, a replay, wrong signatures, another org's
event, role changes, and erasure (including before the removal).

`tests/admetos-shared-model.test.ts` pins the copied contract values (against
the platform repo when it sits beside this one), the manifest's objects and
events, cards, envelopes, signatures and sealing. `tests/admetos-intake.test.ts`
covers the identity rules, dedupe, rollback, the outbox and subscriptions
against an in-memory database.

## Conformance

`tests/admetos-conformance.test.ts` runs the Admetos conformance kit against
Scalar's real code: the webhook, back-channel logout and MCP routes, the
bearer and access token checks, the outbox drain and the envelope builders,
over the in-memory database (`tests/admetos-fakes.ts`) and the kit's mock
issuer and recording bus, which also answers Scalar's machine token requests
and subscriptions calls. Scalar's own calls (subscribing a new org, draining
a person's contact event) are checked for trace context as well as its
reactions. Every rule must run and pass; the test fails on any
rule that is skipped or fails. Three rules the kit itself rules out from the
manifest (claim events, a quiet watch, declarations that read an argument)
are pinned by id, so any other rule that stops applying fails the test. The
lifecycle rules also check that a session ends when the person's access
does, for the organizations the kit ends (deleted, uninstalled, removed by
another app), and the key-retirement rule runs on a fresh key cache each run.
The test also checks that the manifest's `mcp.tools`
equals `SCALAR_MCP_TOOLS` and that the endpoint lists exactly those tools.
Set `CONFORMANCE_VERBOSE=1` (with `--reporter=verbose`) to print each rule.

The kit is vendored, not installed: `tests/support/admetos-conformance/`
holds a build of the kit (`platform/packages/conformance` in the Admetos
repo), with a header naming the source path, the commit and the hash of the
body. `node scripts/vendor-admetos-conformance.mjs <admetos checkout>
<commit>` rebuilds it from that commit with the checkout's own esbuild, and
`--check` compares the copy with that build byte for byte. Without a
checkout, the test fails when the body no longer matches its recorded hash.

## Commercial integration checks

Use the same revision of each application intended for release. From the
Scalar checkout, use Node 24 and a Python environment with Marketer's
dependencies and jsonschema. All inputs are synthetic. No delivery to an
external service is needed.

```sh
bash scripts/check-commercial.sh ../agentform/convex/lib/admetosObjects.ts ../Admetos ../autocontent
```

For the database suite, provision a disposable PostgreSQL instance with
pgvector on the loopback interface at port 55488. Create an empty
`scalar_test` database for the local `scalar` role. Apply the previous
schema, then apply `prisma/supabase-setup.sql` twice. Run the following
only against the disposable instance.

```sh
SCALAR_TEST_DB=1 POSTGRES_PRISMA_URL=postgresql://scalar@127.0.0.1:55488/scalar_test pnpm exec vitest run tests/commercial-db.test.ts
```

Before rollout, verify the replacement uniqueness index and the old
purchase keys. Back up the database. Once two purchases exist for a buyer
in one pipeline, restoring the old pair restriction can fail. Pause new
writes and repair forward while preserving records and corrections.
