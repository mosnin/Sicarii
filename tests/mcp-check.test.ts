import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as mcpPost } from "@/app/api/mcp/[transport]/route";
import { prismaAdmetosStore } from "@/lib/admetos/store";
import { resetKeyCaches } from "@/lib/admetos/tokens";
import { defaultAiSdrConfig } from "@/lib/ai-sdr";
import { FakeDb } from "./admetos-fakes";
import { mockIssuer, TEST_ORG, type MockIssuer } from "./support/admetos-conformance/index.js";
import { formatMcpCheck, readToolsFromManifest, runMcpCheck, runMcpEvals } from "./support/mcp-check";

// Scalar's /api/mcp/mcp under MCPJam (the Admetos repository's platform/docs/testing/mcp.md): the real route,
// its real auth and the real tool code, with Postgres the in-memory fake the conformance suite uses and the
// Admetos issuer a local key. `pnpm mcp:check` runs this file alone and prints every rule;
// `MCP_CHECK_UPDATE=1` rewrites the committed tool surface. Model evals sit behind MCP_EVALS=1.

const live = vi.hoisted(() => ({ db: {} as object }));
vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_t, key) => Reflect.get(live.db, key) }) }));

const SITE = "https://www.tryscalar.xyz";
const MCP_URL = `${SITE}/api/mcp/mcp`;
const AUDIENCE = "urn:admetos:app:scalar";
const SNAPSHOT = path.join(__dirname, "mcp-surface/scalar.json");
const manifest = JSON.parse(readFileSync(path.join(__dirname, "../public/.well-known/admetos-app.json"), "utf8"));

let issuerHttp: Server | undefined;
let iss: MockIssuer;

/** Prisma models the in-memory fake does not hold answer as empty tables, so a read tool over them finds nothing, as it does for a new workspace. */
function withEmptyTables(base: Record<string, unknown>): object {
  const empty = {
    findMany: async () => [],
    findFirst: async () => null,
    findUnique: async () => null,
    count: async () => 0,
    $executeRaw: async () => 0,
    $queryRaw: async () => [],
    aggregate: async () => ({ _sum: {}, _count: 0, _avg: {}, _max: {}, _min: {} }),
    groupBy: async () => [],
    // Per-tenant settings rows (OutreachSettings) are created on first read.
    upsert: async (args: { create?: object }) => ({ ...(args?.create ?? {}) }),
  };
  return new Proxy(base, { get: (t, key) => (key in t ? t[key as string] : typeof key !== "string" ? undefined : key.startsWith("$") ? empty[key as "$executeRaw" | "$queryRaw"] : empty) });
}

async function serveIssuer(): Promise<MockIssuer> {
  let url = "";
  issuerHttp = createServer((req, res) => {
    const pathname = new URL(req.url!, url).pathname;
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (pathname === "/.well-known/openid-configuration") {
      return send(200, {
        issuer: url,
        authorization_endpoint: `${url}/oauth2/authorize`,
        token_endpoint: `${url}/oauth2/token`,
        jwks_uri: `${url}/.well-known/jwks.json`,
        end_session_endpoint: `${url}/oauth2/end-session`,
      });
    }
    if (pathname === "/.well-known/jwks.json") return send(200, issuer.publicJwks);
    send(404, {});
  });
  await new Promise<void>((r) => issuerHttp!.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(issuerHttp.address() as AddressInfo).port}`;
  const issuer = await mockIssuer(url);
  return issuer;
}

beforeAll(async () => {
  iss = await serveIssuer();
  vi.stubEnv("ADMETOS_ISSUER", iss.issuer);
  vi.stubEnv("ADMETOS_CLIENT_ID", "scalar");
  vi.stubEnv("ADMETOS_CLIENT_SECRET", "placeholder-mcp-check-secret");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", SITE);
  vi.stubEnv("DO_NOT_TRACK", "1");
  vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "1");
});
afterAll(async () => {
  vi.unstubAllEnvs();
  if (issuerHttp) await new Promise((r) => issuerHttp!.close(r));
});

const handler: typeof fetch = async (input, init) => mcpPost(new Request(input, init));

/** A workspace with an owner signed in through Admetos, and a contact and a company made through the MCP itself. */
const setupId = randomUUID();
const projectId = randomUUID();
const taskId = randomUUID();
const crmField = randomUUID();
const workbookId = randomUUID();
const parentId = randomUUID();
async function seed() {
  resetKeyCaches();
  const db = new FakeDb();
  const client = db.client();
  live.db = withEmptyTables(client as unknown as Record<string, unknown>);
  await prismaAdmetosStore(client).signIn({
    issuer: iss.issuer,
    subject: "usr_test0001",
    email: "owner@mcp-check.invalid",
    emailVerified: true,
    name: "Test Owner",
    sid: `sid_${randomUUID()}`,
    org: { ...TEST_ORG, slug: TEST_ORG.id, role: TEST_ORG.role as "owner" | "admin" | "member" },
    expiresAt: new Date(Date.now() + 3600_000),
  });
  // Include actual dependent rows in the transaction client. A read-only
  // check must exercise both the plan and its evidence, without any writes.
  const userId = db.t.workspaces[0].workspaceId;
  const now = new Date();
  const project = { id:projectId, name:"Test", slots:2, paused:false, updatedAt:now, revision:0 };
  const parent = { id:parentId, requestKey:"verify", title:"Verify company", kind:"research", state:"ready", estimateSeconds:10, leaseUntil:null, dueAt:null };
  const child = { ...parent, id:taskId, requestKey:"review", title:"Review evidence", state:"waiting", kind:"review" };
  const raw = client.$queryRaw.bind(client);
  const execute = client.$executeRaw.bind(client);
  Object.assign(client, {
    $executeRaw: async (...args: Parameters<typeof execute>)=>{
      const [stmt]=args;
      if(!("strings" in stmt)&&stmt[0].includes("set_config('statement_timeout'")) return 1;
      return execute(...args);
    },
    $queryRaw: async (...args: Parameters<typeof raw>) => {
      const [sql, source] = args;
      if (!("strings" in sql) && sql[0].includes("set_config('statement_timeout'")) return [{now}];
      if ("strings" in sql) {
        const statement = sql.strings.join("?");
        const parameters = (sql as {strings:string[], values?:unknown[]}).values ?? [];
        if (parameters.includes(userId) && statement.includes("FROM outcomes GROUP BY GROUPING SETS"))
          return [{ week:null,accepted:0,excluded:0,observed:0,mature:0,wins:0,replies:0,unknown:0,
            interested:0,optOut:0,broken:0,ambiguous:0,incomplete:0,unlinked:0,threadOnly:0,uncertain:0,
            bounces:0,automated:0,delayed:0,underDay:0,underWeek:0 }];
        const targets = db.t.contacts.filter(c => c.userId===userId && parameters.includes(c.id));
        if (parameters.includes(userId) && statement.includes("identity FROM contacts"))
          return targets.map(c => ({id:c.id, name:c.name, updatedAt:now,identity:c.email}));
        if (parameters.includes(userId) && statement.includes("jsonb_build_object(") && statement.includes("FROM contacts r"))
          return targets.map(c => ({id:c.id, data:{name:c.name,status:"NEW",email:c.email},entityId:c.entityId}));
      }
      if ("strings" in sql || !sql[0].includes('"registeredUntil", "autoRenew", inbox')) return raw(...args);
      // The live query joins only AgentMail addresses owned by this workspace.
      const block = source as {strings:string[]; values:unknown[]};
      if (!block.strings.join("?").includes("FROM scalar_sales_domains") || !block.values.includes(userId))
        throw Error("Unexpected mailbox scope");
      return [{id:taskId, domain:"lab.invalid", address:"sales@lab.invalid", state:"requested",revision:0,createdAt:now,updatedAt:now,inbox:null}];
    },
    campaign: {
      findFirst: async ({where}:{where:{userId:string;id:string}}) => {
        if (where.userId!==userId || where.id!=="camp_none") throw Error("Unexpected campaign scope");
        return null;
      },
      findMany: async () => [],
      count: async () => 0,
      groupBy: async () => [],
    },
    outreachSettings:{findUnique:async()=>null,upsert:async({create}:{create:object})=>create},
    outboundEmail:{findMany:async()=>[],findFirst:async()=>null,count:async()=>0,groupBy:async()=>[]},
    salesCrmField: {
      findMany: async ({where}:{where:{userId:string;recordKind:string}}) => where.userId===userId && where.recordKind==="contact" ?
        [{ id:crmField,recordKind:"contact",label:"Tier",valueType:"TEXT",key:"tier",revision:1,options:[],description:null,archivedAt:null }] : [],
      findFirst: async ({where}:{where:{id:string;userId:string}})=>where.id===crmField&&where.userId===userId?{id:crmField}:null,
    },
    salesSource: {findMany:async({where}:{where:{userId:string}})=>{
      if(where.userId!==userId)throw Error("Unexpected evidence scope");
      return [];
    }},
    knowledgeRevision:{findFirst:async()=>null},
    ...Object.fromEntries(["mailbox","mailMessage"].map(table=>[table,{
      findFirst:async()=>null,findMany:async()=>[],findUnique:async()=>null,count:async()=>0,groupBy:async()=>[],
    }])),
    aiSdrConfig:{findMany:async({where}:{where:{userId:string;id?:{in:string[]}}})=>{
      if(where.userId!==userId || (where.id && !where.id.in.includes(setupId)))throw Error("Unexpected setup scope");
      const terms=defaultAiSdrConfig();
      return [{id:setupId,userId,revision:1,name:terms.name,state:terms.state,terms,updatedAt:now,plan:null}];
    }},
    salesCrmValueChange: {findMany:async()=>[]},
    salesCrmView: {findMany:async()=>[]},
    salesCrmValue: {findMany:async()=>[]},
    salesWorkbook: {
      findMany:async()=>[],
      findFirst:async({where}:{where:{id:string;userId:string}}) =>
        where.id===workbookId && where.userId===userId?{id:workbookId,revision:1,visibility:"WORKSPACE",recordKind:"contact",queuedMicros:0}:null,
    },
    salesWorkbookVersion:{findUnique:async()=>({archived:false,definition:{
      kind:"contact",schemaVersion:1,maxCostMicros:1000,columns:[
        {id:"work",label:"Title",kind:"enrichment",attribute:"jobTitle",freshForMinutes:20},
      ]
    }})},
    salesWorkbookRun:{findMany:async()=>[]},
    salesWorkbookRow:{findMany:async()=>[]},
    salesResearchRequest:{...client.salesResearchRequest,findMany:async()=>[]},
    salesProject: {
      findFirst: async ({where}:{where:{id:string;userId:string}}) => where.id===projectId && where.userId===userId ? project:null,
      findMany: async ({where}:{where:{userId:string}}) => where.userId===userId ? [{...project,_count:{tasks:2}}] : [],
    },
    salesTask: {
      findMany: async () => [parent,child],
      findFirst: async ({where}:{where:{id:string;projectId:string}}) => where.id===taskId && where.projectId===projectId ?
        {...child,prerequisites:[{required:parent}],dependents:[],_count:{dependents:0},receipts:[{state:"waiting",actor:"human:fixture",revision:0,createdAt:now}]} : null,
    },
    salesTaskDependency: { findMany:async()=>[{taskId,requiredId:parentId}] },
  });
  return db;
}

const write = () => iss.accessToken({ audience: AUDIENCE, sub: "usr_test0001", scope: "context:write" });
const readOnly = () => iss.accessToken({ audience: AUDIENCE, sub: "usr_test0001", scope: "context:read" });

async function make(token: string, tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await handler(MCP_URL, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
  });
  const text = await res.text();
  const body = JSON.parse(text.startsWith("event:") ? text.split("\n").find((l) => l.startsWith("data:"))!.slice(5) : text) as {
    result?: { isError?: boolean; content: { text: string }[] };
  };
  const out = body.result?.content[0]?.text ?? "";
  if (body.result?.isError) throw new Error(`${tool}: ${out}`);
  return JSON.parse(out) as Record<string, unknown>;
}

describe("Scalar MCP check", { timeout: 180_000 }, () => {
  it("passes the MCPJam check against /api/mcp/mcp", async () => {
    await seed();
    const token = await write();
    const entity = (await make(token, "create_entity", { name: "Prospect Co", website: "https://prospect.example.invalid" })) as { entity?: { id: string }; id?: string };
    const entityId = entity.entity?.id ?? entity.id!;
    const contact = (await make(token, "create_contact", { name: "Ada Prospect", email: "ada@prospect.example.invalid", entityId })) as { contact?: { id: string }; id?: string };
    const contactId = contact.contact?.id ?? contact.id!;
    const panel = (await make(token, "save_panel", { title: "Pipeline by stage", definition: { source: "deals", dimension: "stage" } })) as { id: string };

    const report = await runMcpCheck({
      name: "scalar",
      target: { url: MCP_URL, fetch: handler, token },
      readTools: readToolsFromManifest(manifest),
      fixtures: {
        sales_outbox:{view:"open",limit:3},
        sales_review_copy:{campaignId:"camp_none",limit:2},
        sales_campaign_outcomes:{campaignId:"camp_none",from:"2026-01-01",through:"2026-01-31"},
        sales_workbook_plan:{projectId,workbook:{id:workbookId,revision:1},maxCallMicros:500,rows:[{id:contactId}]},
        sales_workbooks:{kind:"contact"},
        sales_workbook_runs:{id:workbookId},
        sales_evaluate_workbook:{
          definition:{kind:"contact",schemaVersion:1,maxCostMicros:0,columns:[
            {id:"person",label:"Name",kind:"crm",field:{kind:"core",field:"name"}},
          ]},rows:[{id:contactId}]
        },
        sales_check_claims:{expectedRevision:0,claims:[{sourceId:setupId,statement:"Absent statement"}]},
        sales_sdr_capacity:{setups:[{id:setupId,revision:1}]},
        sales_fields: {kind:"contact"},
        sales_records: {query:{schemaVersion:2,kind:"contact"},columns:["name","company"]},
        sales_field_history: {fieldId:crmField,record:{kind:"contact",id:contactId}},
        sales_views: {kind:"contact"},
        sales_task: { projectId, taskId },
        sales_plan: { projectId },
        get_entity: { id: entityId },
        get_contact: { id: contactId },
        list_emails: { contactId },
        list_social_messages: { contactId },
        list_contact_calls: { contactId },
        list_activities: { contactId },
        search_crm: { query: "Ada" },
        recall: { query: "Ada" },
        get_provenance: { recordType: "contact", recordId: contactId },
        get_panel: { id: panel.id },
        list_signals: { urn: `urn:admetos:scalar:contact:${contactId}` },
        get_swarm_run: { id: "run_none" },
        get_segment: { id: "seg_none" },
        get_pipeline: { id: "pipe_none" },
        get_opportunity_review: { entryId: "missing" },
        get_opportunity_committee: { entryId: "missing" },
        pipeline_forecast: { pipelineId: "pipe_none" },
        pipeline_metrics: { pipelineId: "pipe_none" },
        get_outbound_email: { id: "out_none" },
        review_email: { contactId, subject: "Quick question", body: "Saw your new location opening. Want a hand with bookings?" },
        get_conversation: { contactId },
        get_campaign: { id: "camp_none" },
        lint_email: { subject: "Quick question", body: "Saw your new location opening. Want a hand with bookings?" },
        get_playbook: { id: "observation-question" },
        estimate_discovery: { kind: "find_companies", count: 10 },
        consent_check: { phone: "+15555550100" },
        get_entity_signals: { entityId },
        compliance_check: { contactId },
      },
      toolErrorsExpected: {
        get_swarm_run: "the workspace has no swarm runs",
        get_segment: "the workspace has no segments",
        get_pipeline: "the workspace has no pipelines",
        get_opportunity_review: "the workspace has no opportunities",
        get_opportunity_committee: "the workspace has no opportunities",
        pipeline_forecast: "the workspace has no pipelines",
        pipeline_metrics: "the workspace has no pipelines",
        get_outbound_email: "the workspace has no outbound email",
        sales_campaign_outcomes: "the workspace has no campaigns",
        sales_review_copy: "the workspace has no campaigns",
        get_campaign: "the workspace has no campaigns",
      },
      snapshot: { path: SNAPSHOT },
      auth: {
        forbidden: { token: await iss.accessToken({ audience: AUDIENCE, sub: "usr_test0001", scope: "profile" }), why: "an Admetos token with neither context scope" },
      },
    });
    expect(report.failures, formatMcpCheck(report)).toEqual([]);
  });

  it("refuses a write from a token that may only read, as a tool error", async () => {
    await seed();
    const token = await readOnly();
    await expect(make(token, "create_entity", { name: "Nope Co" })).rejects.toThrow(/create_entity: .*(scope|write|not allowed|insufficient)/i);
    await expect(make(token, "sales_campaign_outcomes", {
      campaignId: "camp_none", from: "2026-01-01", through: "2026-01-31",
    })).rejects.toThrow(/campaign not found/i);
    await expect(make(token, "sales_review_copy", {campaignId:"camp_none"})).rejects.toThrow(/campaign unavailable/i);
    // Reads stay open to the same token.
    await expect(make(token, "list_entities", {})).resolves.toBeTruthy();
  });

  it("answers a valid token with no context scope 403 insufficient_scope, and a bad token 401", async () => {
    await seed();
    const init = (token: string) => ({ method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    const noScope = await handler(MCP_URL, init(await iss.accessToken({ audience: AUDIENCE, sub: "usr_test0001", scope: "profile" })));
    expect(noScope.status).toBe(403);
    expect(noScope.headers.get("www-authenticate")).toContain("insufficient_scope");
    expect(((await noScope.json()) as { error: string }).error).toBe("insufficient_scope");
    const bad = await handler(MCP_URL, init("not-a-token"));
    expect(bad.status).toBe(401);
    expect(bad.headers.get("www-authenticate")).toContain("resource_metadata");
  });

  it("serves a valid token from an address that has spent its failure budget (ADR 0062)", async () => {
    await seed();
    // One address shared by many callers (an office, a carrier NAT): one of them loops on a bad token.
    const from = { "x-forwarded-for": "203.0.113.77" };
    const init = (token: string) => ({ method: "POST", headers: { ...from, "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    for (let i = 0; i < 60; i++) expect((await handler(MCP_URL, init(`not-a-token-${i}`))).status).toBe(401);
    const refused = await handler(MCP_URL, init("not-a-token-again"));
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    // The others behind the same address keep working.
    expect((await handler(MCP_URL, init(await write()))).status).toBe(200);
  });

  it("model evals pick the tool a person means (only with MCP_EVALS=1)", async () => {
    await seed();
    const out = await runMcpEvals({
      target: { url: MCP_URL, fetch: handler, token: await write() },
      cases: [
        { id: "find-lead", prompt: "Find the contact named Ada Prospect in my CRM", expectTool: "search_crm" },
        { id: "balance", prompt: "How many credits do I have left?", expectTool: "get_balance" },
      ],
    });
    if (out) for (const r of out) expect(r.accuracy, r.id).toBeGreaterThanOrEqual(0.66);
  });
});
