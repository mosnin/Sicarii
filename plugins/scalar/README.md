# Scalar agent skills

Scalar owns CRM records, sales projects, pipeline decisions and outreach state. Admetos controls identity, permissions, the wallet and cross-product delegation. This directory contains the source for the guides and an optional direct Claude Code connector.

## Use Admetos MCP

1. In Accounts choose the organization, confirm Scalar is installed and copy the workspace MCP URL. Use the connection and sign-in method shown for that workspace.
2. Request the minimum scope. Start with `admetos_search` for app `scalar` and query `sales_guide`, then use `admetos_describe` on the returned name.
3. Call `admetos_call` with `{"name":"scalar_sales_guide","arguments":{"query":"sales_claim"}}`. Read just the selected guide with `{"name":"scalar_sales_guide","arguments":{"slug":"scalar-fleet"}}`.
4. If the gateway or guide is missing, check installation and release with the workspace owner. An older deployment may expose fewer tools. Never use a second credential to get past a denial.

The Skills page also copies or downloads one Markdown file. Compatible clients can discover the catalog on the trusted Scalar origin at `/.well-known/agent-skills/index.json`. Verify each SHA-256 digest against the bytes you received. Review before installing. Keep credentials in your client secret store.

## Choose a workflow

| Goal | Skill |
| --- | --- |
| Find a tool and handle authorization | [Connection](skills/scalar-mcp-agent/SKILL.md) |
| Coordinate leased work | [Projects](skills/scalar-fleet/SKILL.md) |
| Reconcile a payment or approval | [Controls](skills/scalar-controls/SKILL.md) |
| Find accounts and buyers | [Discovery](skills/scalar-discover/SKILL.md), [Treg](skills/scalar-prospect/SKILL.md) |
| Verify or link existing records | [Enrichment](skills/scalar-enrich/SKILL.md), [Contact links](skills/scalar-link-contacts/SKILL.md) |
| Review new evidence | [Signals](skills/scalar-intent-monitors/SKILL.md) |
| Prepare a sender and campaign | [Mailboxes](skills/scalar-mailboxes/SKILL.md), [Outreach](skills/scalar-outbound/SKILL.md) |
| Handle inbound messages | [Replies](skills/scalar-inbox/SKILL.md) |
| Evaluate performance | [Experiments](skills/scalar-experiments/SKILL.md), [Pipeline](skills/scalar-pipeline/SKILL.md) |

## Direct Claude Code connector

Install this plugin only for a direct connection to the production Scalar origin shown in [its manifest](.claude-plugin/plugin.json). For a governed workspace connection, install the skills alone and use the Admetos gateway instead. Never supply an Admetos credential to this plugin.

From a reviewed clone of `mosnin/Sicarii`, at the repository root, run the following Claude Code commands.

```text
/plugin marketplace add ./
/plugin install scalar@scalar-marketplace
/reload-plugins
```

Alternatively, run `claude --plugin-dir ./plugins/scalar`. The connector uses the client's `SCALAR_API_KEY` variable for the Scalar endpoint at `https://www.tryscalar.xyz/api/mcp/mcp`. An administrator can issue an expiring direct key in Settings, under Agent. Give each worker a separate project key. Revoke old credentials when replacing them.

Check the tools advertised to this credential. A worker or coordinator starts with `sales_work` and uses the bundled `scalar-fleet` skill. A project key has no general CRM, messaging or purchasing access.

## Maintain the catalog

Edit the source files here and [catalog.json](catalog.json), then run `pnpm skills:sync` and `pnpm skills:check` at the repository root. Commit the generated indexes and public files together. These public guides must contain no secrets, customer records or private instructions.

See [agent operations](../../docs/operations/agents.md) for the discovery budget, role differences and troubleshooting.
