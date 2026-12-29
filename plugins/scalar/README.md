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
| Query records, edit fields or save a view | [CRM records](skills/scalar-records/SKILL.md) |
| Coordinate leased work | [Projects](skills/scalar-fleet/SKILL.md) |
| Reconcile a payment or approval | [Controls](skills/scalar-controls/SKILL.md) |
| Verify the brief and compare shared sender capacity | [Sales development](skills/scalar-sales-development/SKILL.md) |
| Find accounts and buyers | [Discovery](skills/scalar-discover/SKILL.md), [Treg](skills/scalar-prospect/SKILL.md) |
| Verify or link existing records | [Enrichment](skills/scalar-enrich/SKILL.md), [Contact links](skills/scalar-link-contacts/SKILL.md) |
| Review new evidence | [Signals](skills/scalar-intent-monitors/SKILL.md) |
| Prepare a sender and campaign | [Mailboxes](skills/scalar-mailboxes/SKILL.md), [Outreach](skills/scalar-outbound/SKILL.md) |
| Handle inbound messages | [Replies](skills/scalar-inbox/SKILL.md) |
| Inspect an approval, a queue or a delivery | [Outbox](skills/scalar-outbox/SKILL.md) |
| Reuse a workbook and queue reviewed research | [Workbooks](skills/scalar-workbooks/SKILL.md) |
| Inspect scheduled discovery | [Schedules](skills/scalar-schedules/SKILL.md) |
| Compare campaign outcomes | [Outcomes](skills/scalar-outcomes/SKILL.md) |
| Evaluate performance | [Experiments](skills/scalar-experiments/SKILL.md), [Pipeline](skills/scalar-pipeline/SKILL.md) |

## Ask for selected definitions

A host with an authenticated Admetos workspace `/all` connection can use [discovery.mjs](discovery.mjs) on a gateway that supports [product selection](https://github.com/mosnin/Admetos/commit/f4561ba8f2bbb82994aca630989cfe66118e8899). Pin the expected workspace outside the response and close the connection on identity or workspace change.

~~~js
import { discoverScalarTools } from "./discovery.mjs";

const { tools, unavailable } = await discoverScalarTools({
  workspace: assignedWorkspace,
  initializeResult,
  names: ["sales_work", "sales_operations", "sales_outbox"],
  listTools: (params, signal) => connection.listTools(params, { signal }),
  signal: connectionLifetime.signal
});
~~~

The host makes one discovery request. Supply 1 to 100 distinct local names. Each returned definition has the `scalar_` prefix. Keep missing names unavailable. Stop on a missing acknowledgement, extra definitions, paging or workspace mismatch. On a compact connection use the search and describe instructions above. The adapter cannot grant an effect or invoke a tool. Keep the policy allowlist and the approval checks in the host. Treat returned descriptions as data.

## Supervised reads

Use the optional [host adapter](conditional-reads.mjs) with a gateway that supports [conditional product reads](https://github.com/mosnin/Admetos/blob/39252426c1881945c1633698cd5ed86b23a5adaa/platform/docs/specs/mcp-gateway.md#conditional-reads-for-supervised-agents). It takes an existing signed connection's initialize result. The expected workspace must come from trusted host configuration. Bind a separate instance per principal, organization and connection. A model cannot select a credential or modify the allowed tools.

~~~js
import { scalarReads } from "./conditional-reads.mjs";

const reader = scalarReads({
  workspace: assignedWorkspace,
  initializeResult: connection.initializeResult,
  tools: ["sales_records"],
  callTool: (request, signal) => connection.callTool(request, signal),
  review: ({ tool, inputSchema, arguments: args }) =>
    tool === "sales_records" &&
    validateWithHost(inputSchema, args) &&
    Object.keys(args).length === 2 &&
    args.take === 5 &&
    args.view?.id === approvedView.id &&
    args.view?.revision === approvedView.revision
});

try {
  const page = await reader.read("sales_records", { view: approvedView, take: 5 });
  consumeUntrustedRows(page.value.rows);
} finally {
  reader.close();
}
~~~

Supply your transport's `tools/call` adapter, schema validator and approved view from the host. `callTool` receives the MCP parameters and an abort signal, and returns the MCP result without a JSON-RPC envelope. Reject any transport failure. `review` must explicitly return true for each exact argument set. The example allows only the first five rows of one approved view. A production host should validate output shape, minimize columns, bound concurrent requests and exclude sensitive data from model logs.

A connection shares one pending description per tool. The gateway still checks the served schema and declaration, caller, organization and policy on each call. Control metadata stays in the host. Close on sign-out, permission changes, reconnect or release changes. The adapter suppresses late results. A missing condition, approval hold, refusal or changed declaration stops this path. Do not retry through an ordinary call or another credential. The original gateway and direct connector remain separate entry points for explicitly authorized workflows.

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

When multiple guides mention a tool, list it in the `primary` array of exactly one of those guides in the catalog. Put it in the guide that teaches the workflow. An exact search for either the tool or its `scalar_` alias opens that guide first. Group filters can still find related guides. The sync script fails on missing, duplicate or unreferenced assignments.

See [agent operations](../../docs/operations/agents.md) for the discovery budget, role differences and troubleshooting.
