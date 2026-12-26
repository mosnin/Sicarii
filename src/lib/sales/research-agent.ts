import type { z } from "zod";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { catalogCall } from "@/lib/research-operations";
import { accountQuery, type AccountLookup } from "./account-matches";
import { emailQuery, emailOutput, type EmailLookup, type MailPreview } from "./work-email";
import { blockedFields, checkResearchTarget, verifyResult, requireVisibleAddress } from "./research-access";
import { researchCaller, type ResearchCaller } from "./research-ledger";
import { accounts, addresses, lookup, prospects, type candidates } from "./treg";

export async function agentPeople<T extends ReturnType<typeof candidates> | MailPreview>(
  c: ResearchCaller,
  preview: T,
) {
  return prisma.$transaction(async (tx) => {
    await verifyResult(tx, c, preview, false);
    if ("verification" in preview && preview.verification) {
      await requireVisibleAddress(tx, c.userId, preview.verification.email);
    }
    const domains = [...new Set(preview.people.map((p) => p.domain))];
    const emails = preview.people.flatMap((p) => (p.email ? [p.email] : []));
    const blocked = await blockedFields(tx, c.userId, domains, emails);
    const people = preview.people.filter((p) => !blocked.has(p.domain) && !(p.email && blocked.has(p.email)));
    return {
      ...preview,
      people,
      ...(people.length < preview.people.length
        ? {
            withheld: preview.people.length - people.length,
            providerChecked: undefined,
            confidence: undefined,
          }
        : {}),
    };
  });
}

export async function agentProspects(userId: string, q: z.infer<typeof lookup>) {
  const c = researchCaller(userId);
  await checkResearchTarget(c, q.domain);
  return agentPeople(c, await prospects(userId, q));
}

export async function agentAccounts(userId: string, q: AccountLookup) {
  const c = researchCaller(userId);
  await checkResearchTarget(c, q.domain);
  const preview = await accounts(userId, q);
  return prisma.$transaction(async (tx) => {
    await verifyResult(tx, c, preview, false);
    const blocked = await blockedFields(
      tx,
      userId,
      preview.companies.map((r) => r.domain),
    );
    const companies = preview.companies.filter((r) => !blocked.has(r.domain));
    const withheld = preview.companies.length - companies.length;
    return { ...preview, companies, ...(withheld ? { withheld } : {}) };
  });
}
export async function agentEmail(userId: string, q: EmailLookup) {
  const c = researchCaller(userId);
  await checkResearchTarget(c, q.domain, q.email);
  return agentPeople(c, await addresses(userId, q));
}

// Keep compatible catalog requests on the same verified path as the
// dedicated tool. Never return provider raw records or silently drop filters.
export async function agentCatalog(userId: string, q: Parameters<typeof catalogCall>[1]) {
  const tool = q.tool;
  if (tool === "treg.companies.search" || tool === "treg.companies.enrich") {
    const query = accountQuery(tool, q.arguments ?? {}, q.maxCostMicros ?? 0);
    if (!query) throw new OpError("Use sales_accounts with supported company filters and a ceiling.");
    const { companies, source, ...receipt } = await agentAccounts(userId, {
      ...query,
      requestKey: q.requestKey,
    });
    return {
      ...receipt,
      result: { tool: source, output: query.mode === "source" ? { companies } : (companies[0] ?? null) },
    };
  }
  if (tool === "treg.people.email.find" || tool === "treg.people.email.verify") {
    const query = emailQuery(tool, q.arguments ?? {}, q.maxCostMicros ?? 0);
    if (!query) throw new OpError("Use sales_email with a verified identity or work address and a ceiling.");
    const preview = await agentEmail(userId, { ...query, requestKey: q.requestKey });
    return {
      receipt: preview.receipt,
      operationId: preview.operationId,
      reviewUntil: preview.reviewUntil,
      replayed: preview.replayed,
      outputUnavailable: preview.outputUnavailable,
      result: { tool: preview.source, output: emailOutput(preview) },
    };
  }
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
