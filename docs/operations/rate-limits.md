# Shared request limits

Use one shared counter service for every Scalar process that handles a given workspace. Request limits bound the number of calls. Admetos grants, spending policy, project slots, recipient suppression and mailbox headroom still apply independently.

## Select the backend

| Configuration | Production behavior |
|---|---|
| Both Upstash settings present | One Redis script increments and expires a fixed-window counter. Existing bucket names remain valid during the rollout. |
| No Upstash settings and POSTGRES_PRISMA_URL present | The primary database owns each window and atomically admits a request if capacity remains. No separate Redis service is required. |
| SCALAR_RATE_LIMIT_BACKEND set to postgres or upstash | Require the selected service. Set this explicitly during a migration. |
| Invalid choice, incomplete selected settings or missing production store | Reject ordinary limited calls. Record the condition without logging identifying keys. |

Development and unit tests without a selected backend or Redis settings use local counters. The environment doctor checks production readiness even on a developer machine. A configured store must still pass an actual read and write from each deployment.

## Interactive sales reads

Within a workspace each signed operator has separate one-minute read budgets. Work lists and general reads allow 90 requests. Task details and plans share 60. Research, plans for recurring research, matches and history share 60. Operations allows 30 and graph settings allow 12. Unknown view strings stay in the general budget. The browser honors a valid Retry-After of 1 to 60 seconds once for a GET, and aborts the wait on a workspace or query change. These budgets never increase the workspace's sending or spending authority.

## Release and verify

1. Follow the [migration and recovery procedure](migration.md) before deploying the application. Run `pnpm db:verify` with the application role. This read-only check compares catalog metadata with the generated layout. It reads no customer records. Confirm the primary application role can read and write `scalar_rate_windows`. Keep public Data API roles out. Use a single primary for all regions.
2. Choose one backend for the fleet. Switching stores creates new counters. Drain traffic or wait for active windows to end and switch all replicas together. Keep workspace and spend constraints unchanged.
3. Use a synthetic workspace to run `pnpm exec vitest run tests/rate*.test.ts tests/env-doctor.test.ts`. For the database leg, set SCALAR_LOCAL_FIXTURE only in a disposable database. The test exercises expiry and deletes expired fixture counters.
4. From a local checkout with PostgreSQL 17 and pgvector, point SCALAR_PG_BIN at its binary directory. Run `node scripts/benchmarks/project-load.mjs 100 2 4`. Separate processes race for 64 admissions from 512 attempts. Check the count and a single reset boundary before comparing latency.
5. Verify an ordinary refusal, the advertised retry time, reset, a withdrawal during degraded operation and recovery. Watch for capacity contention, connection-pool waits and the size of the expired backlog.

## Data and failure policy

The Postgres store keeps a pseudonymous digest of the key and window length, a usage count, the latest number granted and an expiry in epoch milliseconds. It has one row per distinct bucket and duration. A new window reuses the row. In the existing maintenance pass a worker removes up to 5,000 expired rows at a time, skips locked rows and never deletes a live replacement. Expired rows cease to count independently of physical cleanup.

A transport or configuration failure cannot issue a second allowance from an independent store. Ordinary calls receive a temporary refusal. To keep signed opt-outs accessible and allow configuration diagnosis, the two public route classes for unsubscribe and health retain local limits during a rate service outage. An unsubscribe still needs its valid token and a successful database write. Retry failed suppressions before any further outreach. The log event `ratelimit.unavailable` identifies the backend and retry interval without the request key or error body.

Redis saves an application database write per request and may be useful when the primary is busy. Postgres avoids an extra vendor and has one clock for all replicas. Compare storage churn, lock waits, provider charges, network latency and the rate of successful work under the intended deployment before moving between stores.

## Burst experiment

To reproduce the local comparison, run `node scripts/benchmarks/project-load.mjs 50 2 4 12`. The fourth argument requests 12 pairs of warmed bursts. Each burst sends 512 requests from four Node processes against one bucket with a capacity of 64. Each pair alternates which implementation goes first. Both use the same SQL, one with single requests and one grouping up to 128 requests that already arrived in the same event-loop turn. Only waiting callers can use the grant. The server never holds a reserve for future requests.

On 26 December 2026, the median command count fell from 512 to 25 and median time fell from 1,185.7 ms to 101.9 ms. All 12 paired bursts were faster with grouping. Every burst admitted exactly 64 callers, each with a distinct remaining count and one reset boundary. Compare this with separated arrivals in the target environment. Grouping helps most when the same caller or tenant has many requests in flight and has little effect across independent counters. The experiment excludes the public gateway, cold starts and supplier I/O.
