# Scalar and Admetos integration lab

Run these checks in clean, trusted local checkouts. The lab uses Node 24, PostgreSQL 17 with pgvector, the built Scalar app and the Admetos platform e2e workspace. It refuses local Scalar environment files. Install the platform dependencies from the lockfile and build Scalar before starting. Use an unprivileged OS user with permission to run initdb and to create a temporary test under platform/e2e/test. Put the PostgreSQL tools on PATH or set SCALAR_PG_BIN to their directory.

    node scripts/admetos-lab/verify.mjs ../Admetos/platform

Use a gateway checkout with the catalog rejection handling from Admetos PR 100. The launch baseline used for Accounts, Research, Billing and Events was 4f5607e. The gateway test checks for HTTP 401 after a signed principal loses access.

To include the Marketer consumer, provide a second checkout containing the Scalar bus test. Install its dev dependencies in .venv with uv sync --frozen --extra dev first. The lab creates a separate database for Marketer on the same private socket, migrates it and passes the original webhook bytes, signatures and temporary simulation keys to the test over stdin. No customer inputs or live API keys are needed.

    node scripts/admetos-lab/verify.mjs ../Admetos/platform ../autocontent

## What the test proves

* The Accounts registration form accepts Scalar's published manifest. A person can complete the code exchange, switch organizations and read the work an agent did.
* The gateway can enumerate every declared tool across pages and use search, describe and call in compact mode. A policy refusal has no side effect. A repeated submission creates one task and a repeated completion has one result.
* A private response produces no contact. A consented response delivered twice produces one contact and one attribution receipt. A stale human review is refused. The original close, corrected value, reopening and loss share an ordered history.
* The event subscription and outbox jobs run Scalar's source functions. With Marketer supplied, its webhook receives the six signed commercial deliveries in reverse order and then again. The assertions check the ledger and the current deal separately.
* A Treg fixture contains a conflicting name and a wrong company. The wallet must release the unused hold, capture the receipt amount and refuse an unfunded workspace before it reaches the provider.
* A real Accounts operator action inside the lab revokes an agent. The bus delivers the revocation to Scalar. The open lease must move to review, and a late completion must fail.

## Where the simulation ends

The lab uses the Admetos Workers and their local D1 test adapters. Govern policy, the Treg provider, the mailer, the realtime service, DNS and the telemetry sink use fixtures. The TellMe sender is a synthetic, registered publisher. The test neither provisions an installation in production nor certifies external delivery. It makes no domain purchases, real charges or outreach requests. Do not publish raw test logs. Use the lines prefixed with LAB for aggregate evidence.
