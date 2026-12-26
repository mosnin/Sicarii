# Scalar

The CRM your agents run. Next.js 16 (App Router), React 19, TypeScript,
Tailwind v4, Prisma on Supabase Postgres, Admetos sign-in, Stripe + x402 billing.
Agents operate the CRM over MCP; deep context lives in `CLAUDE.md` and
`docs/README.md`.

See the [sales platform map and release gates](docs/blueprint/README.md) for integration boundaries and testing.

## Local setup

```bash
cp .env.local.example .env.local   # fill in keys
pnpm install --frozen-lockfile
pnpm dev
```

- `pnpm build` compiles the app only. It no longer runs `prisma db push`: the
  preflight needed `POSTGRES_URL_NON_POOLING` at build time, which preview
  deploys do not have, so every deploy failed before Next ever compiled.
- **Apply schema changes deliberately, before releasing anything that depends
  on them:** `pnpm db:deploy` against the target database. It applies
  additive changes only, refuses anything that can lose data, and keeps the
  pgvector HNSW index that a plain `prisma db push` (`pnpm db:push`) drops.
  Never add `--accept-data-loss` casually.
- `pnpm lint`, `pnpm test` (vitest), `npx tsc --noEmit` before shipping.

## Environment doctor

This app has ~15 optional-but-load-bearing integrations, each gated behind an
env var, each failing differently when missing (some 501, some silently
no-op, some throw at request time). Run the doctor before you assume
something is broken:

```bash
pnpm run doctor   # note: `pnpm doctor` (no `run`) invokes pnpm's own
                  # built-in doctor command instead, not this script
```

It reports PASS / MISSING / PARTIAL per integration, grouped the same way as
`.env.local.example` (Auth, Database, Discovery providers, Enrichment
providers, Agent runtime, Billing, Rate limiting, MCP auth), and ends with a
summary count. It never prints secret values, only which env var names are
set.

The same report is available as JSON at `/api/health` (public, no auth) so it
can be curled after a deploy with no shell access to the server:

```bash
curl https://<your-deployment>/api/health
```

Both the CLI and the route read the same check logic from
`src/lib/env-doctor.ts`, so they can't drift apart.

## Production requirements (founder actions)

- **Upstash Redis (required):** set `UPSTASH_REDIS_REST_URL` and
  `UPSTASH_REDIS_REST_TOKEN`. Without them every rate limit is per-serverless-
  instance and bypassable across autoscaled instances; the app logs a SECURITY
  error once per instance until configured.
- `OAUTH_SIGNING_SECRET` (falls back to `CLERK_SECRET_KEY` with a warning).
- Stripe: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_*`
  (including `STRIPE_PRICE_TEAM` for the team plan).
- Clerk: enable Organizations and subscribe the webhook to `organization.*`
  and `organizationMembership.*` events (Teams).
- Supabase: run `prisma/supabase-setup.sql` (generated from the schema; its last statement is the pgvector HNSW index)
  once in the SQL editor, or `pnpm db:deploy`, which also creates the index.

## MCP

The agent-facing server is `/api/mcp/mcp` (streamable HTTP; SSE at
`/api/mcp/sse`), authenticated with per-user API keys (`scl_...`, minted in
Settings) or OAuth. The tool contract is documented in
`plugins/scalar/skills/scalar-mcp-agent/SKILL.md`.

The MCP check (`pnpm mcp:check`, MCPJam through `tests/mcp-check.test.ts`) runs in the normal test run, offline: initialize, every input schema, every read tool called once, a 401 without a credential, a read-only token's write refused, and the tool surface plus a digest of the instructions held to `tests/mcp-surface/scalar.json` (`MCP_CHECK_UPDATE=1` rewrites it). Model evals run only with `MCP_EVALS=1`.

Smoke-test a live server (proves list limits are enforced; the key is never
printed):

```bash
SCALAR_API_KEY=scl_... pnpm smoke:mcp                 # production endpoint
SCALAR_API_KEY=scl_... node scripts/mcp-smoke.mjs https://<preview>/api/mcp/mcp
```
