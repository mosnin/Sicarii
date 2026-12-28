# Scalar

Scalar is the sales system for people and agents in Admetos. The candidate
uses Next.js 16, React 19, TypeScript, Tailwind v4 and Prisma on Postgres.
Admetos manages sign-in, permissions, shared spending, service discovery,
events and research. Scalar records each sales decision, approved action
and receipt. Existing local billing paths remain available to eligible accounts.

See the [platform map and release gates](docs/blueprint/README.md), the
[operator checklist](docs/operations/connections.md) and
[workspace guides](https://docs.admetos.si/scalar).

## Local setup

```bash
cp .env.local.example .env.local   # fill in keys
pnpm install --frozen-lockfile
pnpm dev
```

- `pnpm build` compiles the app only. It no longer runs `prisma db push`: the
  preflight needed `POSTGRES_URL_NON_POOLING` at build time, which preview
  deploys do not have, so every deploy failed before Next ever compiled.
- **Rehearse storage changes before releasing dependent code.** Run
  `pnpm db:rehearse --suite` with Docker, then follow the [migration
  procedure](docs/operations/migration.md) on isolated restores. Preview
  with `pnpm db:deploy --stage --dry-run`. Staging preserves the older
  purchase key. `pnpm db:compare` checks original rows. `pnpm db:deploy`
  finishes the reviewed change and `pnpm db:verify` inspects the runtime
  role and layout. A plain schema push can remove the vector and queue indexes.
- `pnpm lint`, `pnpm test` (vitest), `npx tsc --noEmit` before shipping.

## Environment doctor

Use the repository script to check the requirements for the workflow you are deploying.
Profiles are additive. A research installation needs workspace, gateway and billing settings.

```bash
pnpm run doctor --profile=workspace
pnpm --silent run doctor --profile=research --json
pnpm run doctor --profile=platform
pnpm run doctor
```

With no arguments the script prints the historical inventory of all integrations,
including optional services and legacy providers. The public `/api/health`
returns that inventory and the profile checks under `configuration`. They report
settings by name and never connect to a provider. See
[deployment and workspace checks](docs/operations/connections.md) to verify
the installed app, current organization, remote subscriptions and actual receipts.

## Production requirements

- Register the approved origin, callback, back-channel logout, manifest and MCP resource with Admetos. Install in each organization with reviewed scopes.
- Use a shared rate limiter. Select the primary Postgres database with the current schema or both Upstash Redis settings across all instances. See [rate limit operations](docs/operations/rate-limits.md).
- Keep direct OAuth secrets separate from Admetos credentials. Clerk variables only support legacy verification and migration.
- Verify [shared wallet operations](docs/operations/shared-wallet.md) before enabling new organizations or transferring a balance. Retain local Stripe credentials and price IDs only where those payment paths are in service.
- Apply reviewed database changes separately. Confirm table, index and extension support before changing traffic.

## MCP

The agent-facing server is `/api/mcp/mcp` (streamable HTTP; SSE at
`/api/mcp/sse`), authenticated through the Admetos gateway, workspace keys (`scl_...`, minted in
Settings) or OAuth. The tool contract is documented in
`plugins/scalar/skills/scalar-mcp-agent/SKILL.md`.

The MCP check (`pnpm mcp:check`, MCPJam through `tests/mcp-check.test.ts`) runs in the normal test run, offline: initialize, every input schema, every read tool called once, a 401 without a credential, a read-only token's write refused, and the tool surface plus a digest of the instructions held to `tests/mcp-surface/scalar.json` (`MCP_CHECK_UPDATE=1` rewrites it). Model evals run only with `MCP_EVALS=1`.

Smoke-test a live server (proves list limits are enforced; the key is never
printed):

```bash
SCALAR_API_KEY=scl_... pnpm smoke:mcp                 # production endpoint
SCALAR_API_KEY=scl_... node scripts/mcp-smoke.mjs https://<preview>/api/mcp/mcp
```
