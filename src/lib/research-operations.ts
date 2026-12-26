// Admetos research for Scalar's agent and MCP tools: web research with
// citations and the shared tool catalog (Admetos ADR 0033). One layer, so the
// in-app agent and the MCP server ask the same way and get the same refusals.
//
// The workspace must be linked to an Admetos org: research is paid from that
// org's Admetos wallet, so nothing here touches Scalar's credits.
//
// Accuracy rule: these calls only read. Nothing they return is written to a
// contact or entity here, and the agent is told to verify name AND company or
// domain before it saves anything that came from them.

import { runPaid, finishResearch } from "@/lib/sales/research-execution";
import { actingAgent } from "@/lib/admetos/corrections";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { orgForTenant } from "@/lib/admetos/outbox";
import { TokenCache, type BusDeps } from "@/lib/admetos/bus";
import { callResearch, researchConfig, type ResearchConfig, type ResearchRequest } from "@/lib/admetos/research";

const tokens = new TokenCache();
const liveDeps: BusDeps = { fetch: (i, init) => fetch(i, init), now: () => Date.now(), cache: tokens };

/** The processors an agent may start from Scalar: the quick ones. Deeper ones are minutes to hours and dollars a run. */
export const SCALAR_PROCESSORS = ["lite", "base", "core"] as const;
export type ScalarProcessor = (typeof SCALAR_PROCESSORS)[number];

/**
 * Highest ceiling Scalar lets one catalog call ask for, in micro-dollars
 * ($0.25). Without one, research's own default ceiling applies.
 */
export const CATALOG_CALL_CEILING_MICROS = 250_000;

export interface ResearchOps {
  cfg: ResearchConfig | null;
  orgFor(userId: string): Promise<string | null>;
  deps: BusDeps;
  managed?: boolean;
}

const live = (): ResearchOps => {
  const cfg = researchConfig();
  return { cfg, managed: true, orgFor: (userId) => (cfg ? orgForTenant(prisma, cfg.token, userId) : Promise.resolve(null)), deps: liveDeps };
};

export function isResearchConfigured(): boolean {
  return researchConfig() !== null;
}

async function ask(userId: string, req: ResearchRequest, ops: ResearchOps, requestKey?: string): Promise<unknown> {
  if (!ops.cfg) throw new OpError("Research isn't configured (RESEARCH_URL and the Admetos client are missing).", 501);
  const orgId = await ops.orgFor(userId);
  if (!orgId) throw new OpError("Research needs this workspace linked to an Admetos org. Sign in with Admetos to link it.", 409);
  // An app token can name an agent on the hold. Only use the principal
  // authenticated by Scalar. Never trust the caller's body for this identity.
  const agentId = actingAgent();
  const call = req.method === "POST" && agentId
    ? { ...req, body: { ...req.body as object, agentId } }
    : req;
  const cfg=ops.cfg;
  if(ops.managed && call.method==="POST"){
    return runPaid(userId,orgId,call,requestKey,r=>callResearch(cfg,orgId,r,ops.deps));
  }
  const out = await callResearch(cfg, orgId, call, ops.deps);
  if (!out.ok) throw new OpError(out.message, out.status, "admetos");
  if(ops.managed && call.method==="GET" && call.path.startsWith("/v1/tasks/")){
    await finishResearch(userId,orgId,call.path.slice("/v1/tasks/".length),out.value);
  }
  return out.value;
}

/** Search the web for a question. Ranked pages with excerpts, and a receipt. */
export function researchWeb(
  userId: string,
  q: { objective: string; queries: string[]; mode?: "fast" | "advanced"; maxResults?: number;requestKey?:string;maxCostMicros?:number },
  ops: ResearchOps = live(),
) {
  const { objective, queries, mode, maxResults } = q;
  return ask(userId, { method: "POST", path: "/v1/search", body: { objective, queries, mode, maxResults,maxCostMicros:q.maxCostMicros } }, ops, q.requestKey);
}

/** Start a research task that answers with citations, reasoning and confidence per field. */
export function startResearch(
  userId: string,
  q: { question: string; processor?: ScalarProcessor; outputSchema?: Record<string, unknown>;requestKey?:string;maxCostMicros?:number },
  ops: ResearchOps = live(),
) {
  const body = { input: q.question,maxCostMicros:q.maxCostMicros, processor: q.processor ?? "base", ...(q.outputSchema ? { outputSchema: q.outputSchema } : {}) };
  return ask(userId, { method: "POST", path: "/v1/tasks", body }, ops, q.requestKey);
}

/** Read a research task: its state, and once done its output and basis. */
export async function getResearch(userId: string, id: string, ops: ResearchOps = live()) {
  if (!/^rtk_[a-z0-9]{16,32}$/.test(id)) throw new OpError("That is not a research task id (rtk_...).", 400);
  return ask(userId, { method: "GET", path: `/v1/tasks/${id}` }, ops);
}

/** Search the tool catalog. Free. */
export function catalogSearch(userId: string, query: string, limit?: number, ops: ResearchOps = live()) {
  const qs = new URLSearchParams({ q: query, ...(limit ? { limit: String(limit) } : {}) });
  return ask(userId, { method: "GET", path: `/v1/catalog/search?${qs.toString()}` }, ops);
}

const TOOL_ID = /^[a-z0-9][a-z0-9_-]{0,63}(\.[a-z0-9][a-z0-9_-]{0,63}){0,7}$/;

/** One catalog tool: its inputs, typical cost and whether it can be called. Free. */
export async function catalogDescribe(userId: string, tool: string, ops: ResearchOps = live()) {
  if (!TOOL_ID.test(tool)) throw new OpError("That is not a catalog tool id.", 400);
  return ask(userId, { method: "GET", path: `/v1/catalog/tools/${tool}` }, ops);
}

/** Call a read-only catalog tool. Paid from the Admetos wallet, never past Scalar's ceiling. */
export async function catalogCall(
  userId: string,
  q: { tool: string; arguments?: Record<string, unknown>; maxCostMicros?: number;requestKey?:string },
  ops: ResearchOps = live(),
) {
  if (!TOOL_ID.test(q.tool)) throw new OpError("That is not a catalog tool id.", 400);
  const body: Record<string, unknown> = { tool: q.tool, arguments: q.arguments ?? {} };
  if (q.maxCostMicros !== undefined) body.maxCostMicros = Math.min(Math.max(1, Math.floor(q.maxCostMicros)), CATALOG_CALL_CEILING_MICROS);
  return ask(userId, { method: "POST", path: "/v1/catalog/call", body }, ops, q.requestKey);
}
