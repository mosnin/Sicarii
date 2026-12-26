import type { z } from "zod";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { catalogCall } from "@/lib/research-operations";
import { blockedFields, checkResearchTarget, verifyResult } from "./research-access";
import { researchCaller, type ResearchCaller } from "./research-ledger";
import { lookup, prospects, type candidates } from "./treg";

export async function agentPeople(c: ResearchCaller, preview: ReturnType<typeof candidates>) {
  return prisma.$transaction(async (tx) => {
    await verifyResult(tx, c, preview, false);
    const domains = [...new Set(preview.people.map((p) => p.domain))];
    const emails = preview.people.flatMap((p) => (p.email ? [p.email] : []));
    const blocked = await blockedFields(tx, c.userId, domains, emails);
    const people = preview.people.filter((p) => !blocked.has(p.domain) && !(p.email && blocked.has(p.email)));
    return {
      ...preview,
      people,
      ...(people.length < preview.people.length ? { withheld: preview.people.length - people.length } : {}),
    };
  });
}

export async function agentProspects(userId: string, q: z.infer<typeof lookup>) {
  const c = researchCaller(userId);
  await checkResearchTarget(c, q.domain);
  return agentPeople(c, await prospects(userId, q));
}

// Keep compatible catalog requests on the same verified path as the
// dedicated tool. Never return provider raw records or silently drop filters.
export async function agentCatalog(userId: string, q: Parameters<typeof catalogCall>[1]) {
  const tool = q.tool;
  if (tool !== "treg.people.search" && tool !== "treg.people.enrich") return catalogCall(userId, q);
  const source = tool === "treg.people.search";
  const args = q.arguments ?? {};
  const allowed = new Set(
    source ? ["company_domain", "title", "full_name", "limit"] : ["domain", "full_name"],
  );
  const input = lookup.safeParse({
    mode: source ? "source" : "enrich",
    domain: source ? args.company_domain : args.domain,
    fullName: args.full_name,
    title: args.title,
    limit: args.limit,
    requestKey: q.requestKey,
    maxCostMicros: q.maxCostMicros,
  });
  if (!input.success || Object.keys(args).some((k) => !allowed.has(k)))
    throw new OpError(
      "Use sales_prospects with a company domain, supported filters and an explicit ceiling.",
    );
  const { people, source: route, ...receipt } = await agentProspects(userId, input.data);
  const rows = people.map((p) => ({
    full_name: p.name,
    company_domain: p.domain,
    title: p.title,
    ...(p.email ? { work_email: p.email } : {}),
  }));
  return { ...receipt, result: { tool: route, output: source ? { people: rows } : (rows[0] ?? null) } };
}
