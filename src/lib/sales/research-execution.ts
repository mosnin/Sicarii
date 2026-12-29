import { z } from "zod";
import { openSecret, sealSecret } from "@/lib/admetos/bus";
import type { ResearchAnswer, ResearchRequest } from "@/lib/admetos/research";
import type { SalesResearchRequest } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { prisma } from "@/lib/prisma";
import { accountLookup, accountQuery, companies } from "./account-matches";
import { emailLookup, emailQuery, workEmails, emailOutput } from "./work-email";
import { candidates, fullIdentity, lookup, object } from "./candidates";
import { fingerprint, researchCaller, reserve, settle } from "./research-ledger";
import { routeFor, workbookCheck } from "./research-spec";

const route = z.enum([
  "treg.people.search",
  "treg.people.enrich",
  "treg.companies.search",
  "treg.companies.enrich",
  "treg.people.email.find",
  "treg.people.email.verify",
]);
const ref = z.string().regex(/^rsr_[A-Za-z0-9_]{8,64}$/);
const receipt = z.object({ id: ref, costMicros: z.number().int().min(0) });
const task = z.string().regex(/^rtk_[a-z0-9]{16,32}$/);
const retention = 6 * 60 * 60 * 1000;
const price: Record<string, number> = { fast: 1000, advanced: 5000, lite: 5000, base: 10000, core: 25000 };
const key = () => {
  const encoded = process.env.SCALAR_RESEARCH_CACHE_KEY?.trim();
  if (!encoded || !/^[A-Za-z0-9+/]{43}=$/.test(encoded)) return null;
  const value = Buffer.from(encoded, "base64");
  return value.length === 32 ? value : null;
};
export const cacheEnabled = () => Boolean(key());
const binding = (row: SalesResearchRequest) =>
  ["treg", row.orgId, row.userId, row.id, row.fingerprint].join("/");

// Save only the matched fields needed for a time-limited human review. A
// receipt alone never authorizes an import or a follow-up message.
function sealMatches(
  row: SalesResearchRequest,
  req: ResearchRequest,
  value: unknown,
): { sealedResult?: string; purgeAt?: Date } {
  const k = key();
  const tool = route.safeParse(row.operation);
  const result = object(object(value).result);
  if (!k || !tool.success || result.tool !== tool.data) return {};
  const args = object(object(req.body).arguments);
  const seal = (query: unknown, output: unknown) => {
    const serialized = JSON.stringify({ query, result: { tool: tool.data, output } });
    return {
      sealedResult: sealSecret(k, serialized, binding(row)),
      purgeAt: new Date(Date.now() + retention),
    };
  };
  if (tool.data.startsWith("treg.companies.")) {
    const query = accountQuery(tool.data, args, row.ceilingMicros);
    if (!query) return {};
    return seal(query, { companies: companies(value, query).companies });
  }
  if (tool.data.startsWith("treg.people.email.")) {
    const query = emailQuery(tool.data, args, row.ceilingMicros);
    if (!query) return {};
    return seal(query, emailOutput(workEmails(value, query)));
  }
  const enrich = tool.data === "treg.people.enrich";
  const query = lookup.safeParse({
    mode: enrich ? "enrich" : "source",
    domain: enrich ? args.domain : args.company_domain,
    fullName: args.full_name,
    limit: enrich ? undefined : args.limit,
    maxCostMicros: row.ceilingMicros,
  });
  if (!query.success || (enrich && !fullIdentity(query.data.fullName))) return {};
  const people = candidates(value, query.data).people;
  const output = {
    people: people.map((p) => ({
      full_name: p.name,
      company_domain: p.domain,
      job_title: p.title,
      work_email: p.email,
    })),
  };
  return seal(query.data, output);
}
export function readMatches(row: SalesResearchRequest) {
  const k = key();
  if (!k || !row.purgeAt || row.purgeAt.getTime() <= Date.now() || !row.sealedResult) return null;
  const raw = openSecret(k, row.sealedResult, binding(row));
  if (!raw) return null;
  const parsed = object(JSON.parse(raw));
  const result = object(parsed.result);
  if (result.tool !== row.operation || !route.safeParse(result.tool).success) return null;
  const response = {
    result,
    receipt: { id: row.receiptId, costMicros: row.costMicros },
    operationId: row.id,
    reviewUntil: row.purgeAt,
    replayed: true,
  };
  if (row.operation.startsWith("treg.companies.")) {
    const query = accountLookup.safeParse(parsed.query);
    return query.success
      ? { kind: "company" as const, response, preview: companies(response, query.data) }
      : null;
  }
  if (row.operation.startsWith("treg.people.email.")) {
    const query = emailLookup.safeParse(parsed.query);
    return query.success
      ? { kind: "email" as const, response, preview: workEmails(response, query.data) }
      : null;
  }
  const query = lookup.safeParse(parsed.query);
  return query.success
    ? { kind: "person" as const, response, preview: candidates(response, query.data) }
    : null;
}
export async function purgeResearchResults() {
  const now = new Date();
  const rows = await prisma.salesResearchRequest.findMany({
    where: { purgeAt: { lte: now } },
    orderBy: { purgeAt: "asc" },
    take: 500,
    select: { id: true },
  });
  if (!rows.length) return { count: 0 };
  return prisma.salesResearchRequest.updateMany({
    where: { id: { in: rows.map((r) => r.id) }, purgeAt: { lte: now } },
    data: { sealedResult: null, purgeAt: null },
  });
}

function replay(row: SalesResearchRequest) {
  if (row.state === "released")
    throw new OpError("This request was refused. Resolve the cause and authorize a new key.", 409, "admetos");
  if (row.state !== "settled" && row.state !== "running")
    throw new OpError(
      "Research is pending or needs review. Check operation " + row.id + " before retrying.",
      409,
      "admetos",
    );
  const cached = readMatches(row);
  if (cached) return cached.response;
  if (!row.receiptId)
    throw new OpError(
      "Reconciled manually. View the original operation in research history.",
      409,
      "admetos",
    );
  return {
    operationId: row.id,
    replayed: true,
    outputUnavailable: true,
    ...(row.remoteTaskId
      ? { id: row.remoteTaskId, state: row.state === "running" ? "running" : "settled" }
      : {}),
    result: { tool: row.operation },
    receipt: { id: row.receiptId, costMicros: row.costMicros ?? 0 },
  };
}

export async function runPaid(
  userId: string,
  orgId: string,
  req: ResearchRequest,
  requestKey: string | undefined,
  dispatch: (r: ResearchRequest) => Promise<ResearchAnswer>,
) {
  const c = researchCaller(userId);
  const body = object(req.body);
  const asyncTask = req.path === "/v1/tasks";
  const isSearch = req.path === "/v1/search";
  const tool = String(body.tool ?? "");
  const operation = asyncTask
    ? "research_start"
    : isSearch
      ? "research_web"
      : route.safeParse(tool).success
        ? tool
        : "catalog_call";
  const baseline = asyncTask
    ? price[String(body.processor ?? "base")]
    : isSearch
      ? price[String(body.mode ?? "advanced")]
      : 50000;
  const ceilingMicros = Number(body.maxCostMicros ?? baseline);
  const call = { ...req, body: { ...body, maxCostMicros: ceilingMicros } };
  const requestFingerprint = fingerprint(call);
  // Workbook calls also check the exact wire request, using the pinned
  // CRM identity inside the reservation transaction (validateSubject).
  if (c.job && !workbookCheck(c.job.check)) {
    // Check what will actually go on the wire before reserving any money.
    // A new adapter must not broaden an approved search or omit its principal.
    const { check } = c.job;
    const agentId = /^mcp:admetos:(agt_[A-Za-z0-9_]{8,64})$/.exec(c.actor)?.[1];
    const expected = {
      method: "POST",
      path: "/v1/catalog/call",
      body: {
        tool: routeFor(check),
        arguments:
          check.mode === "company"
            ? { domain: check.domain }
            : { company_domain: check.domain, title: check.title, limit: check.limit },
        maxCostMicros: check.maxCostMicros,
        agentId,
      },
    };
    if (fingerprint(expected) !== requestFingerprint)
      throw new OpError("Research request changed. No funds reserved.", 409);
  }
  const { row, fresh } = await reserve(c, {
    orgId,
    operation,
    ceilingMicros,
    requestKey,
    fingerprint: requestFingerprint,
  });
  if (!fresh) return replay(row);

  let answer: ResearchAnswer;
  try {
    answer = await dispatch(call);
  } catch {
    await settle(row, { state: "uncertain", reason: "connection_lost" });
    throw new OpError("No research receipt. Review " + row.id + " before retrying.", 503, "admetos");
  }
  if (!answer.ok) {
    // A transport error can follow a successful charge. Known refusals and
    // provider failures explicitly guaranteed free by Research release funds.
    const released =
      [400, 401, 402, 403, 404, 422, 429].includes(answer.status) ||
      ["provider_failed", "token_unavailable", "provider_unconfigured", "billing_unavailable"].includes(
        answer.code,
      );
    await settle(row, { state: released ? "released" : "uncertain", reason: "http_" + answer.status });
    throw new OpError(
      released ? answer.message : "Unconfirmed research. Review operation " + row.id + " in Admetos.",
      answer.status,
      "admetos",
    );
  }
  const value = object(answer.value);
  const checked = receipt.safeParse(value.receipt);
  const taskId = asyncTask ? task.safeParse(value.id) : null;
  if (
    !checked.success ||
    checked.data.costMicros > ceilingMicros ||
    (route.safeParse(operation).success && object(value.result).tool !== operation) ||
    (asyncTask && (!taskId?.success || value.state !== "running" || checked.data.costMicros !== 0))
  ) {
    await settle(row, { state: "uncertain", reason: "receipt_mismatch" });
    throw new OpError(
      "Research receipt unavailable. Reconcile " + row.id + " before retrying.",
      502,
      "admetos",
    );
  }
  const cache = sealMatches(row, call, value);
  try {
    await settle(row, {
      state: asyncTask ? "running" : "settled",
      receiptId: checked.data.id,
      costMicros: asyncTask ? null : checked.data.costMicros,
      remoteTaskId: taskId?.data,
      ...cache,
    });
  } catch {
    // A conflict on a reused receipt must not release either reservation.
    await settle(row, { state: "uncertain", reason: "settlement_conflict" }).catch(() => {});
    throw new OpError("Receipt conflict. Review " + row.id + " before retrying.", 409, "admetos");
  }
  return { ...value, operationId: row.id, replayed: false, reviewUntil: cache.purgeAt ?? null };
}

// Read-only receipt reconciliation for long-running Admetos tasks. The remote
// task ID and workspace both have to match the reservation that created it.
export async function finishResearch(userId: string, orgId: string, id: string, value: unknown) {
  const v = object(value);
  const done = v.state === "completed" || v.state === "failed";
  if (!done || v.id !== id || !task.safeParse(id).success) return;
  const row = await prisma.salesResearchRequest.findFirst({
    where: { userId, orgId, state: "running", remoteTaskId: id },
  });
  if (!row) return;
  const verified = receipt.safeParse(v.receipt);
  if (
    !verified.success ||
    verified.data.id === row.receiptId ||
    verified.data.costMicros > row.ceilingMicros
  ) {
    await settle(row, { state: "uncertain", reason: "task_receipt_mismatch" });
    return;
  }
  await settle(row, {
    state: "settled",
    costMicros: verified.data.costMicros,
    receiptId: verified.data.id,
  }).catch(async (e) => {
    const after = await prisma.salesResearchRequest.findUnique({ where: { id: row.id } });
    if (after?.state !== "settled" || after.receiptId !== verified.data.id) throw e;
  });
}
