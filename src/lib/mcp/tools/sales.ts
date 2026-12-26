import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDeclaration } from "@/lib/admetos/mcp-tools";
import { actorFrom, gated, type McpExtra } from "@/lib/mcp/helpers";
import * as work from "@/lib/sales/work";
import * as mail from "@/lib/sales/domains";
import { approved } from "@/lib/sales/knowledge";
import { researchSummary } from "@/lib/sales/research-ledger";
import { lookup, prospects } from "@/lib/sales/treg";

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const EXTERNAL = { ...WRITE, openWorldHint: true };
const call = (extra: McpExtra, name: string, fn: (c: work.Caller) => Promise<unknown>, limit = 120) =>
  gated(extra, name, limit, (userId) => fn({ userId, actor: "mcp:" + actorFrom(extra)!.id }));

export function registerSalesTools(server: McpServer) {
  server.tool(
    "sales_work",
    "List projects, or tasks with counts by projectId. Use next as cursor. One page is 30.",
    work.query.shape,
    READ,
    (q, e) => call(e, "sales_work", (c) => work.readWork(c, q)),
  );
  server.tool(
    "sales_project",
    "Create a sales project. Reuse key on retry. Slots cap active work, not spend.",
    work.create.shape,
    WRITE,
    (q, e) => call(e, "sales_project", (c) => work.createProject(c, q), 10),
  );
  server.tool(
    "sales_enqueue",
    "Queue 1 to 100 tasks with distinct stable keys per project. Does not execute them.",
    work.batch.shape,
    WRITE,
    (q, e) => call(e, "sales_enqueue", (c) => work.addTasks(c, q), 30),
  );
  server.tool(
    "sales_claim",
    "Claim up to 20 tasks for 15 minutes. No authority to send or spend. Check leases before acting.",
    work.claim.shape,
    WRITE,
    (q, e) => call(e, "sales_claim", (c) => work.claimTasks(c, q)),
  );
  server.tool(
    "sales_finish",
    "Finish your lease with revision and compact evidence, or hold an uncertain effect for a person.",
    work.finish.shape,
    WRITE,
    (q, e) => call(e, "sales_finish", (c) => work.finishTask(c, q), 300),
  );
  server.tool(
    "sales_sources",
    "Read current human-approved facts, URLs and expiry dates for grounded messaging.",
    {},
    READ,
    (_, e) => call(e, "sales_sources", (c) => approved(c.userId)),
  );
  server.tool(
    "sales_budget",
    "Check shared agent research headroom and per-call cap in micro-USD. Admetos enforces the wallet separately.",
    {},
    READ,
    (_, e) => call(e, "sales_budget", (c) => researchSummary(c)),
  );
  server.tool(
    "sales_prospects",
    "Treg via Admetos wallet. Supply domain, title for sourcing or fullName for enrichment, and a micro-USD ceiling. Use a stable requestKey. Review only.",
    lookup.shape,
    EXTERNAL,
    (q, e) => call(e, "sales_prospects", (c) => prospects(c.userId, q), 10),
  );
  server.tool(
    "sales_mailboxes",
    "List provisioning requests with approval and DNS state. No credentials.",
    {},
    READ,
    (_, e) => call(e, "sales_mailboxes", mail.domains),
  );
  server.tool(
    "sales_request_mailbox",
    "Request one mailbox for a domain. Never buys a domain or activates sending.",
    mail.request.shape,
    WRITE,
    (q, e) => call(e, "sales_request_mailbox", (c) => mail.requestDomain(c, q), 10),
  );
  server.tool(
    "sales_provision_mailbox",
    "Create a paused AgentMail inbox for one human-approved request on a verified domain.",
    { id: z.string().uuid() },
    EXTERNAL,
    ({ id }, e) => call(e, "sales_provision_mailbox", (c) => mail.provision(c, id), 5),
  );
}

export const SALES_TOOL_DECLARATIONS: ToolDeclaration[] = [
  { name: "sales_work", effect: "read" },
  { name: "sales_project", effect: "write", compensation: "manual" },
  { name: "sales_enqueue", effect: "write", compensation: "manual" },
  { name: "sales_claim", effect: "write", compensation: "manual" },
  { name: "sales_finish", effect: "write", compensation: "manual" },
  { name: "sales_sources", effect: "read" },
  { name: "sales_budget", effect: "read" },
  { name: "sales_prospects", effect: "external", areas: ["billing"] },
  { name: "sales_mailboxes", effect: "read" },
  { name: "sales_request_mailbox", effect: "write", compensation: "manual" },
  { name: "sales_provision_mailbox", effect: "external", areas: ["billing"] },
];
