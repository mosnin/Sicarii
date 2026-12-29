import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { z } from "zod";
import { normalize } from "./candidates";
import { websiteHost, type companies } from "./account-matches";
import { readMatches } from "./research-execution";
import { blockedFields, verifyResult } from "./research-access";
import { authorizedOrg, ticket, type ResearchCaller } from "./research-ledger";

type Tx = Prisma.TransactionClient;
type Preview = ReturnType<typeof companies>;
export const acceptCompany = ticket.extend({ position: z.literal(0), confirmed: z.literal(true) }).strict();

export async function known(tx: Tx, userId: string, domains: string[]) {
  if (!domains.length) return [];
  // Older manual records can have only a website. Check for collisions even
  // when the domain column is missing. Never link a conflicting record.
  return tx.entity.findMany({
    where: {
      userId,
      OR: [
        { domain: { in: domains, mode: "insensitive" } },
        ...domains.map((host) => ({ website: { contains: host, mode: "insensitive" as const } })),
      ],
    },
    select: { id: true, name: true, domain: true, website: true, status: true },
    take: 101,
  });
}
export function aligned(records: Awaited<ReturnType<typeof known>>, match: Preview["companies"][number]) {
  const found = records.filter(
    (r) => r.domain?.trim().toLowerCase() === match.domain || websiteHost(r.website) === match.domain,
  );
  const current = found[0];
  if (!current && records.length <= 100) return null;
  if (
    !current ||
    current.status === "ARCHIVED" ||
    records.length > 100 ||
    found.length !== 1 ||
    (current.domain && current.domain.trim().toLowerCase() !== match.domain) ||
    (current.website && websiteHost(current.website) !== match.domain) ||
    normalize(current.name) !== normalize(match.name)
  )
    return false;
  return current.id;
}
// Contact reviews can offer one optional employer for the entire
// single-domain result. Require the original approved company receipt,
// not just another CRM row with a similar name or a matching website.
export async function reviewedEmployer(tx: Tx, userId: string, orgId: string, domain: string) {
  const rows = await tx.$queryRaw<{ entityId: string; requestId: string }[]>`
    SELECT a."entityId", a."requestId"
    FROM entities e JOIN scalar_account_imports a ON a."entityId"=e.id
    JOIN scalar_research_requests r ON r.id=a."requestId"
    WHERE e."userId"=${userId} AND e.domain=${domain}
      AND e.status <> 'ARCHIVED' AND e.source='treg'
      AND r."userId"=e."userId" AND r."orgId"=${orgId}
      AND r.operation='treg.companies.enrich' AND a.position=0
      AND r.state='settled' AND r."receiptId" IS NOT NULL
      AND r."purgeAt" > (clock_timestamp() AT TIME ZONE 'UTC')
    LIMIT 2 FOR SHARE OF e, a, r`;
  if (rows.length !== 1) return null;
  const selected = rows[0];
  const request = await tx.salesResearchRequest.findUnique({ where: { id: selected.requestId } });
  const value = request && readMatches(request);
  const match = value?.kind === "company" ? value.preview.companies[0] : undefined;
  if (!request?.receiptId || !request.purgeAt || match?.domain !== domain) return null;
  // Include legacy CRM rows with only a website when checking ambiguity.
  if (aligned(await known(tx, userId, [domain]), match) !== selected.entityId) return null;
  return {
    choice: { ...selected, name: match.name, domain, reviewUntil: request.purgeAt },
    receiptId: request.receiptId,
    retrievedAt: request.createdAt,
  };
}

export async function companyReview(tx: Tx, c: ResearchCaller, preview: Preview) {
  const hosts = preview.companies.map((p) => p.domain);
  const blocked = await blockedFields(tx, c.userId, hosts);
  const registered = await known(
    tx,
    c.userId,
    hosts.filter((h) => !blocked.has(h)),
  );
  const imports: { position: number; entityId: string }[] = [];
  const unavailable: { position: number; reason: string }[] = [];
  const existing = preview.operationId
    ? await tx.salesAccountImport.findMany({
        where: { requestId: preview.operationId, request: { userId: c.userId } },
        select: { position: true, entityId: true },
      })
    : [];
  const companies = preview.companies.map((match, position) => {
    if (blocked.has(match.domain)) {
      unavailable.push({ position, reason: "Suppressed" });
      return { name: "Company withheld", domain: "" };
    }
    const id = aligned(registered, match);
    const saved = existing.find((r) => r.position === position);
    if (id && (!saved || saved.entityId === id)) imports.push({ position, entityId: id });
    else if (saved || id === false)
      unavailable.push({ position, reason: saved ? "Previously imported" : "Check identity in Companies" });
    return match;
  });
  return { ...preview, companies, imports, unavailable };
}
export function annotateCompanies(c: ResearchCaller, preview: Preview) {
  return prisma.$transaction(async (tx) => {
    await verifyResult(tx, c, preview, true);
    return companyReview(tx, c, preview);
  });
}

export async function saveCompany(c: ResearchCaller, input: z.infer<typeof acceptCompany>) {
  const { id, position } = acceptCompany.parse(input);
  return prisma.$transaction(async (tx) => {
    const orgId = await authorizedOrg(tx, c, true);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"scalar:import:" + c.userId},0))`;
    const row = await tx.salesResearchRequest.findFirst({
      where: { userId: c.userId, orgId, id, state: "settled", operation: "treg.companies.enrich" },
    });
    const result = row && readMatches(row);
    if (!row || !result || result.kind !== "company")
      throw new OpError("Review a current domain enrichment before saving.", 409);
    const match = result.preview.companies[position];
    if (!match) throw new OpError("No confirmed company at this domain.", 409);
    if ((await blockedFields(tx, c.userId, [match.domain])).size)
      throw new OpError("Domain is suppressed.", 409);
    const old = await tx.salesAccountImport.findUnique({
      where: { requestId_position: { requestId: id, position } },
    });
    const found = aligned(await known(tx, c.userId, [match.domain]), match);
    if (old && found === old.entityId) return { entityId: old.entityId, replayed: true };
    if (old || found !== null)
      throw new OpError("This company was saved or has a conflicting identity. Review Companies.", 409);
    const company = await tx.entity.create({
      data: {
        userId: c.userId,
        name: match.name,
        domain: match.domain,
        website: "https://" + match.domain,
        industry: match.industry ?? null,
        size: match.employees ?? null,
        location: match.country ?? null,
        tags: ["Treg"],
        source: "treg",
      },
      select: { id: true },
    });
    await tx.salesAccountImport.create({
      data: { requestId: id, position, actorId: c.actor, entityId: company.id },
    });
    const fields = [
      "name",
      "domain",
      "website",
      ...(match.industry ? ["industry"] : []),
      ...(match.employees ? ["size"] : []),
      ...(match.country ? ["location"] : []),
    ];
    await tx.fieldProvenance.createMany({
      data: fields.map((field) => ({
        recordType: "entity",
        recordId: company.id,
        source: "treg",
        field,
        retrievedAt: row.createdAt,
        verifiedAt: ["name", "domain"].includes(field) ? new Date() : null,
      })),
    });
    await tx.activity.create({
      data: {
        userId: c.userId,
        entityId: company.id,
        kind: "note",
        actorId: c.actor.slice("human:".length),
        actorLabel: "Workspace admin",
        body: "Reviewed the company name and domain from Treg. Admetos receipt " + row.receiptId + ".",
      },
    });
    return { entityId: company.id, replayed: false };
  });
}
