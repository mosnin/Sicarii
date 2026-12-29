# Scalar and Admetos integration lab

Run these checks in clean, trusted local checkouts. The lab uses Node 24, PostgreSQL 17 with pgvector, the built Scalar app and the Admetos platform e2e workspace. It refuses local Scalar environment files. Install the platform dependencies from the lockfile and build Scalar before starting. Use an unprivileged OS user with permission to run initdb and to create a temporary test under platform/e2e/test. Put the PostgreSQL tools on PATH or set SCALAR_PG_BIN to their directory.

    node scripts/admetos-lab/verify.mjs ../Admetos/platform

Use a gateway checkout with the catalog rejection handling from Admetos PR 100. The launch baseline used for Accounts, Research, Billing and Events was 4f5607e. The gateway test checks for HTTP 401 after a signed principal loses access.

To include the Marketer consumer, provide a second checkout containing the Scalar bus test. Install its dev dependencies in .venv with uv sync --frozen --extra dev first. The lab creates a separate database for Marketer on the same private socket, migrates it and passes the original webhook bytes, signatures and temporary simulation keys to the test over stdin. No customer inputs or live API keys are needed.

    node scripts/admetos-lab/verify.mjs ../Admetos/platform ../autocontent

Use `SCALAR_TELLME_SOURCE=/path/to/agentform` to include the reviewed TellMe producer at [cf41546](https://github.com/mosnin/agentform/commit/cf41546c8c3ca9d6022b86cf5b53feec1deb6e99). The lab imports only the pure form and event contract. It checks an opt-out, mismatched policy and wrong organization, then delivers three synthetic submissions twice each. A private submission must produce no contact. Sharing identity without campaign permission creates one contact. Only a separate positive response may add a campaign receipt. Without the path, the run reports `fixture` and covers only the receiver side. Neither option connects to a hosted form.

The same scenario queries `sales_operations` after completed work, looks up the trace in the human log, verifies that a teammate cannot see trace IDs, and checks that a workspace read excludes project titles. Browser checks exercise the time range, latency details, table sorting, a narrow phone and workspace roles.

For the shared-host check, apply Admetos PR 100 including its Accounts and contract changes. Set SCALAR_LAB_MOUNT=1 to route every gateway request under /mcp/workspaces. The default run covers the dedicated host. Both use disposable organizations. No DNS or public routing changes are required.

The optional Accounts launch check runs when the checkout includes the Scalar product panel. Before the browser run, generate its local assets from Admetos/platform with `node apps/web/scripts/build-feedback.mjs`. The browser renders the actual Accounts markup and local styles without executing feedback scripts. The test follows the signed launch path with the same organization. No client credentials are written to screenshots.

Set SCALAR_LAB_CHROMIUM to a local Chromium executable and SCALAR_LAB_SCREENS to an empty private directory for browser checks. These cover light and dark themes, narrow screens, research limits, review, the workspace picker and a two-account project. Each run uses synthetic data.

The lab passes the real Admetos Research Treg adapter a local fetch implementation. It checks the org and agent tags, a unique idempotency key, a decimal USD ceiling, the lack of an end-user header and the returned provider charge. The upstream fixture follows the routed envelope. The browser checks company search, exact-domain review, people search, enrichment, work address discovery and a separate mailbox verdict. It reads the displayed balances before and after the sequence. The scenario checks the resulting Admetos wallet separately. The browser also cancels and reopens a company link, then approves it. A second database connection checks both receipt references, one Admetos `part_of` relationship and no campaign enrollment. A completed run in a private screenshot directory writes `display-proof.json` with the synthetic balances and visible decision labels. Verify the public route descriptions separately with `node scripts/check-treg-contract.mjs`.

### Select product definitions

For a gateway with [single-product discovery](https://github.com/mosnin/Admetos/commit/f4561ba8f2bbb82994aca630989cfe66118e8899) and workspace identity, set `SCALAR_LAB_FILTER=1`. The host asks the workspace `/all` endpoint for sales work, operations, Outbox and one unavailable name. It requires the gateway acknowledgement, checks exactly three qualified definitions and verifies that the unknown name stays unavailable. Add the tokenizer below to compare the returned arrays. The lab still exercises the normal compact connection and the complete paged catalog separately.

### Optional MCP payload measurement

Set SCALAR_LAB_TOKENIZER to an absolute local path to a trusted js-tiktoken installation. The reference run uses version 1.0.21. The lab counts o200k_base tokens in the compact tool definitions, in one sales_work search and description response, and across all pages of full definitions. Only counts enter the log. The check compares serialized tool and content arrays. Total model billing also depends on client wrappers, caching and the work requested.

### Optional Glove round trip

Run the separate Vitest check with SCALAR_LOCAL_FIXTURE=1, a disposable Scalar Postgres test database and SCALAR_GLOVE_SOURCE set to the absolute path of a trusted Glove checkout. Install Glove's development dependencies in both its root and workers directory first. The tested producer revision was 0055098. The fixture uses Glove's own Convex test adapter and local MCP code. A child process with no inherited credentials exchanges payloads through IPC. The fixture blocks outbound fetch. Keep it outside shared deployments.

    pnpm exec vitest run tests/admetos-glove*.test.ts

An explicitly reviewed lead goes to Scalar twice. Scalar's contact envelope goes back to Glove twice. Glove then creates a demo, reschedules and cancels. Reversing and replaying the events must leave one contact with one cancellation and no outgoing mail. This proves payload and ordering compatibility under fixture signing keys. It does not exercise a live installation.

The phone test runs the Glove Worker and its SQLite Durable Object locally in Miniflare. Its outbound service goes only to the Scalar request handler and a synthetic registry. It checks a six-request race, a temporary Scalar outage, a durable withdrawal, a retry and an independent CRM veto. A successful check never supplies consent or initiates a call.

## What the test proves

* A member cannot initiate an import. The admin freezes and cancels, then transfers the exact eligible amount once. Real Billing code receives the import and agent reservations. A duplicate approval cannot charge twice. A fixture search with a result costs 20,000 microdollars. An empty search releases its hold. After the 2,000,000 microdollar import and 2,300 in research usage, the 200,000 initial test balance ends at 2,177,700 with nothing held. Browser tests inspect the admin receipt and the narrower member view.

* The connector fixture signs in through Accounts, reads the consent page, denies access and races two approval submissions. It exchanges the winning code with PKCE, lists the actual tools, refreshes and revokes. The metadata response mirrors a public ChatGPT client document locally. The test makes no calls to ChatGPT or the callback.
* Chromium checks the personal and workspace views in **Settings > Agent**. It cancels a disconnect, removes another member's workspace approval and disconnects a personal app. The parent process verifies both token families are refused and the independent workspace grant still works. Only aggregate results reach the log.
* The Accounts registration form accepts Scalar's published manifest. A person can complete the code exchange, switch organizations and read the work an agent did.
* The gateway can enumerate every declared tool across pages and use search, describe and call in compact mode. A policy refusal has no side effect. A repeated submission creates one task and a repeated completion has one result.
* A project with two research prerequisites releases one review after one atomic report. Repeating the report cannot release it twice. Switching organizations isolates projects and an old tab cannot write into the newly selected workspace.
* A private response produces no contact. A consented response delivered twice produces one contact and one attribution receipt. A stale human review is refused. The original close, corrected value, reopening and loss share an ordered history.
* The event subscription and outbox jobs run Scalar's source functions. With Marketer supplied, its webhook receives the six signed commercial deliveries in reverse order and then again. The assertions check the ledger and the current deal separately.
* A signed agent requests a verified search, receives a distinct Admetos approval, unlocks one dependent and replays the same lease. Only one provider call is made. The browser separately authorizes a company check and opens its saved receipt without another charge.
* A Treg fixture contains a conflicting name and a wrong company. The wallet must release the unused hold, capture the receipt amount and refuse an unfunded workspace before it reaches the provider.
* An invited member can inspect the workspace, pause sending and read masked keys. Forty-three restricted operations refuse changes, including research execution, plan authorization and applying a saved receipt. The owner can resume. The browser checks failure and recovery for clipboard access, key revocation, provider rotation and role changes.
* A human creates a number field. A signed agent edits a cell above the safe JavaScript integer range, retries and reads the original value. A matching private view stays private. Two distinct approvals remove only the view. The browser also exercises paging, keyboard navigation, shift selection, bulk edits, reverting through history, export, reviewed import, a shared view and field revision changes.
* A real Accounts operator action inside the lab revokes an agent. The bus delivers the revocation to Scalar. The open lease must move to review, and a late completion must fail.

## Where the simulation ends

The lab uses the Admetos Workers and their local D1 test adapters. Govern policy, web search, the Treg provider, the mailer, the realtime service, DNS and the telemetry sink use fixtures. The TellMe sender is a synthetic, registered publisher. The test neither provisions an installation in production nor certifies external delivery. It makes no domain purchases, real charges or outreach requests. Do not publish raw test logs. Use the lines prefixed with LAB for aggregate evidence.

## Research schedules

The signed gateway submits a proposal twice. An admin approves it and the agent pauses it before any reservation. A second approved plan runs against the local Treg fixture. Three calls settle for 1,520 micro-USD. The next tick must leave exactly one review task, three receipts and no open hold. Members see counts. The desktop and mobile checks follow the decision, run history, task and evidence. The browser fixture covers six routes and fifteen provider calls in total, with a simulated charge of 7,700 micro-USD across the research checks. See [recurring research](../../docs/operations/schedules.md) for control and recovery steps.

## Inbox setup

The gateway requests the same address twice and checks the filtered list. An admin verifies a synthetic owned domain. The lab exercises the sensitive-action approval votes, creates one paused inbox and replays the approval. A member cannot purchase a registration, read private history, authorize, inspect DNS, withdraw or provision.

With Chromium, the admin reviews the exact one-year fee on a reserved test name, confirms the pending registration, inspects DNS and MX priority, copies a value into a page-local buffer, withdraws and renews approval, and verifies pause, activation and disconnection. Both inboxes must be paused at the end. The mock accepts the expected registration, domain, inbox and status calls only. The router cannot send mail or contact a registrar. See [sender operations](../../docs/operations/mailboxes.md) for real setup and recovery requirements.

## Conditional product reads

Set `SCALAR_LAB_REQUIRE_READS=1` when testing a gateway with the [supervised read extension](https://github.com/mosnin/Admetos/commit/39252426c1881945c1633698cd5ed86b23a5adaa). The scenario imports the exact [host adapter](../../plugins/scalar/conditional-reads.mjs) into its temporary workspace. Two concurrent reads reuse one description. The lab checks the exact saved value and refuses a different organization, a write, a different query and reuse after close. With the flag, the test also fails when the gateway lacks workspace proof. Ordinary tests remain compatible with the earlier Accounts and launch baseline. A branch can support the read extension while lacking the Accounts launch link.

The 167-tool candidate used 36,945 o200k_base tokens for the full two-page set of MCP schema arrays, including gateway tools. The compact array used 1,574. Search and description of `sales_work` added 742. Other tools have different schema sizes. This is a discovery comparison within one synthetic installation. It excludes transport wrappers, inference, calls and result payloads.

## Campaign outcomes

The signed journey uses a paused synthetic inbox on the disposable PostgreSQL socket. It adds 60 accepted first sends, compares the workspace browser request to `sales_campaign_outcomes` through the gateway, and removes the fixtures before other CRM journeys. With Chromium enabled, it commits one more reply, signals the live stream and checks that the original page reflects the additional confirmed result. It also exercises the local scenario, invalid thresholds, weekly CSV, company mode, phone filters, and return to activity. No provider call is made. See [the interpretation guide](../../docs/operations/outcomes.md).
