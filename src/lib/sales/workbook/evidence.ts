import { z } from "zod";
import { OpError } from "@/lib/op-error";
import { Prisma, type SalesResearchRequest } from "@/generated/prisma/client";
import { type Caller, type Tx } from "../records/access";
import { inputText, type Kind, type Core } from "../records/contract";
import { coreSql } from "../records/query";
import { authorizedOrg, hash } from "../research-ledger";
import { readMatches } from "../research-execution";
import { blockedFields } from "../research-access";
import { websiteHost } from "../account-matches";
import { aligned, known } from "../research-company";
import { fullIdentity, normalize } from "../candidates";
import { domain } from "../domain-orders";
import type { Cell, Issue } from "./formula";
import type { Attribute, Row, Column } from "./contract";

export type RecordSource = {
  id: string;
  data: Partial<Record<Core, string | null>>;
  website: string | null;
  entityId: string | null;
  employer: string | null;
  employerSite: string | null;
  employerName: string | null;
  employerStatus: string | null;
};
export async function sources(
  tx: Tx,
  c: Caller,
  kind: Kind,
  ids: string[],
  requested: Set<Core>,
  writing: boolean,
) {
  const contact = kind === "contact";
  const from = contact
    ? Prisma.sql`contacts r LEFT JOIN entities e ON r."entityId"=e.id AND r."userId"=e."userId"`
    : Prisma.sql`entities r`;
  const link = contact
    ? Prisma.sql`r."entityId",e.domain AS employer,e.website AS "employerSite",e.name AS "employerName",e.status::text AS "employerStatus"`
    : Prisma.sql`NULL AS "entityId",NULL AS employer,NULL AS "employerSite",NULL AS "employerName",NULL AS "employerStatus"`;
  // Only identifiers from the CRM registry can become SQL. Keep linked
  // employer reads in the workspace even if an older association is invalid.
  const wanted = new Set<Core>([
    ...requested,
    "name",
    "status",
    ...(contact ? (["company", "email"] as const) : (["domain"] as const)),
  ]);
  const data = Prisma.join([...wanted].map((k) => Prisma.sql`${k}::text,${coreSql[k]}`));
  if (writing && contact) {
    await tx.$queryRaw`SELECT e.id FROM entities e WHERE e."userId"=${c.userId}
    AND e.id IN (SELECT "entityId" FROM contacts WHERE "userId"=${c.userId} AND id IN (${Prisma.join(ids)}))
    ORDER BY e.id FOR SHARE`;
  }
  const entries = await tx.$queryRaw<RecordSource[]>(Prisma.sql`
   SELECT r.id, r.website, ${link}, jsonb_build_object(${data}) AS data
   FROM ${from} WHERE r."userId"=${c.userId} AND r.id IN (${Prisma.join(ids)})`);
  if (entries.length !== ids.length)
    throw new OpError("One or more records are unavailable in this workspace.", 404);
  return new Map(entries.map((r) => [r.id, r]));
}

type Fact = Partial<Record<Attribute, string>>;
type Outcome = { issue: Issue; facts?: never } | { issue?: never; facts: Fact };
export type Evidence = {
  result: Outcome;
  expires: number;
  observed: number;
  receipt?: {
    operationId: string;
    source: string;
    receiptId: string;
    costMicros: number;
    observedAt: string;
    expiresAt: string;
  };
};
const invalid = (issue: Issue): Evidence => ({ result: { issue }, expires: 0, observed: 0 });
export function evidenceCell(
  e: Evidence | undefined,
  key: Attribute,
  freshForMinutes: number,
  now: number,
): Cell {
  if (!e) return { issue: "no_receipt" };
  if (e.result.issue) return { issue: e.result.issue };
  if (e.observed > now || e.expires <= now || e.observed + freshForMinutes * 60000 <= now)
    return { issue: "expired" };
  const value = e.result.facts[key];
  if (!value) return { issue: "blank" };
  if (key === "employees") {
    // The provider also supplies ranges such as 11-50 or 1,000+. Do not
    // silently substitute a midpoint or a lower bound.
    if (
      !/^(?:[1-9]\d{0,8}|[1-9]\d{0,2}(?:,\d{3}){1,2})$/.test(value) ||
      Number(value.replaceAll(",", "")) > 100000000
    )
      return { issue: "invalid" };
    return { value: value.replaceAll(",", "") };
  }
  return inputText.safeParse(value).success ? { value } : { issue: "invalid" };
}
const inbox = z.email().max(254);
const personal = new Set([
  "gmail.com",
  "googlemail.com",
  "hotmail.com",
  "icloud.com",
  "outlook.com",
  "live.com",
  "yahoo.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "fastmail.com",
  "me.com",
  "hey.com",
  "mail.com",
]);
export function identity(current: RecordSource, kind: Kind) {
  const r = current.data;
  if (!r.name || r.status === "ARCHIVED") return null;
  const candidate =
    kind === "company" ? r.domain : (r.email?.trim().toLowerCase().split("@")[1] ?? current.employer);
  const host = domain.safeParse(candidate);
  if (!host.success || personal.has(host.data)) return null;
  const d = host.data;
  if (current.website && websiteHost(current.website) !== d) return null;
  if (kind === "company") return { name: r.name, domain: d };
  const email = r.email?.trim().toLowerCase();
  if (!fullIdentity(r.name) || (email && (!inbox.safeParse(email).success || !email.endsWith("@" + d))))
    return null;
  if (
    current.entityId &&
    (!current.employerName ||
      current.employerStatus === "ARCHIVED" ||
      current.employer?.trim().toLowerCase() !== d ||
      (current.employerSite && websiteHost(current.employerSite) !== d) ||
      (r.company && normalize(r.company) !== normalize(current.employerName)))
  )
    return null;
  if (!email && !current.entityId) return null;
  return { name: r.name, domain: d, email };
}

type Opened = NonNullable<ReturnType<typeof readMatches>>;
type Verified = { entry: SalesResearchRequest; result: Opened };
type Enrichment = Extract<Column, { kind: "enrichment" }>;
async function eligible(tx: Tx, c: Caller, ids: string[], writing: boolean, recent?: Kind) {
  const admin = c.actor.startsWith("human:");
  const orgId = await authorizedOrg(tx, c, admin);
  const limited = admin ? {} : { actorHash: hash(c.userId + "|" + c.actor) };
  if (writing && ids.length)
    await tx.$queryRaw`SELECT id FROM scalar_research_requests
   WHERE "userId"=${c.userId} AND "orgId"=${orgId} AND id IN (${Prisma.join(ids)})
   ORDER BY id FOR SHARE`;
  const entries = await tx.salesResearchRequest.findMany({
    where: {
      ...limited,
      ...(recent
        ? { purgeAt: { gt: new Date() }, createdAt: { gte: new Date(Date.now() - 21600000) } }
        : { id: { in: ids } }),
      userId: c.userId,
      orgId,
      state: "settled",
      receiptId: { not: null },
      costMicros: { not: null },
      operation: {
        in:
          recent === "contact"
            ? ["treg.people.enrich", "treg.people.search", "treg.people.email.find"]
            : recent === "company"
              ? ["treg.companies.enrich"]
              : [
                  "treg.companies.enrich",
                  "treg.people.enrich",
                  "treg.people.search",
                  "treg.people.email.find",
                ],
      },
    },
    ...(recent && { take: 32, orderBy: [{ createdAt: "desc" as const }, { id: "desc" as const }] }),
  });
  const matches = new Map<string, Verified>();
  const expired = new Set<string>();
  for (const entry of entries) {
    if (
      entry.costMicros === null ||
      entry.costMicros < 0 ||
      entry.costMicros > entry.ceilingMicros ||
      !entry.receiptId ||
      !entry.purgeAt
    )
      continue;
    if (+entry.purgeAt <= Date.now()) {
      expired.add(entry.id);
      continue;
    }
    const result = readMatches(entry);
    if (result && result.preview.source === entry.operation && result.preview.receipt.id === entry.receiptId)
      matches.set(entry.id, { entry, result });
  }
  return { matches, expired };
}
function proof(entry: SalesResearchRequest, facts: Fact): Evidence {
  const observed = +entry.createdAt,
    expires = +entry.purgeAt!;
  return {
    result: { facts },
    expires,
    observed,
    receipt: {
      operationId: entry.id,
      source: entry.operation,
      receiptId: entry.receiptId!,
      costMicros: entry.costMicros!,
      observedAt: entry.createdAt.toISOString(),
      expiresAt: new Date(expires).toISOString(),
    },
  };
}
export async function evidence(
  tx: Tx,
  c: Caller,
  kind: Kind,
  rows: Row[],
  records: Map<string, RecordSource>,
  writing: boolean,
  reuse: Enrichment[] = [],
) {
  const ids = [...new Set(rows.flatMap((r) => r.operationId ?? []))];
  const out = new Map<string, Evidence>();
  const search = reuse.length > 0 && rows.some((row) => !row.operationId);
  if (!ids.length && !search) return out;
  const { matches, expired } = ids.length
    ? await eligible(tx, c, ids, writing)
    : { matches: new Map<string, Verified>(), expired: new Set<string>() };
  const recent = search ? (await eligible(tx, c, [], false, kind)).matches : new Map<string, Verified>();
  for (const [id, v] of recent) matches.set(id, v);
  if (!matches.size) {
    for (const row of rows)
      if (row.operationId) out.set(row.id, invalid(expired.has(row.operationId) ? "expired" : "unavailable"));
    return out;
  }
  const domains = new Set<string>(),
    emails = new Set<string>(),
    missing = new Set<string>();
  for (const { result } of matches.values()) {
    if (result.kind === "company") {
      for (const a of result.preview.companies) domains.add(a.domain);
    } else
      for (const p of result.preview.people) {
        domains.add(p.domain);
        if (p.email) emails.add(p.email);
      }
  }
  for (const r of records.values()) if (r.entityId && !r.data.email) missing.add(r.entityId);
  const blocked = await blockedFields(tx, c.userId, [...domains], [...emails]);
  const accounts = kind === "company" ? await known(tx, c.userId, [...domains]) : [];
  const contacts =
    kind === "contact"
      ? await tx.contact.findMany({
          where: {
            userId: c.userId,
            OR: [{ email: { in: [...emails], mode: "insensitive" } }, { entityId: { in: [...missing] } }],
          },
          select: { id: true, email: true, name: true, entityId: true },
          take: 501,
        })
      : [];
  function resolve(row: Row): Evidence {
    const id = row.operationId!;
    const verified = matches.get(id);
    if (!verified) return invalid(expired.has(id) ? "expired" : "unavailable");
    const { entry, result } = verified;
    const r = records.get(row.id)!;
    const who = identity(r, kind);
    if (!who) return invalid("identity");
    if (blocked.has(who.domain) || (who.email && blocked.has(who.email))) return invalid("suppressed");
    if (kind === "company") {
      if (result.kind !== "company" || entry.operation !== "treg.companies.enrich")
        return invalid("identity");
      const a = result.preview.companies[0];
      if (!a || a.domain !== who.domain || normalize(a.name) !== normalize(who.name))
        return invalid("identity");
      if (aligned(accounts, a) !== r.id) return invalid("ambiguous");
      return proof(entry, { employees: a.employees, country: a.country, industry: a.industry });
    }
    if (result.kind === "company") return invalid("identity");
    const people = result.preview.people.filter(
      (p) =>
        p.domain === who.domain &&
        p.email &&
        fullIdentity(p.name) &&
        normalize(p.name) === normalize(who.name),
    );
    const p = people[0];
    if (
      people.length !== 1 ||
      !p?.email ||
      !inbox.safeParse(p.email).success ||
      !p.email.endsWith("@" + who.domain) ||
      (who.email && p.email !== who.email) ||
      (!who.email && entry.operation !== "treg.people.email.find")
    )
      return invalid("identity");
    if (blocked.has(p.email)) return invalid("suppressed");
    const conflict = contacts.some(
      (x) =>
        x.id !== row.id &&
        (x.email?.trim().toLowerCase() === p.email ||
          (!who.email && x.entityId === r.entityId && x.name && normalize(x.name) === normalize(who.name))),
    );
    if (contacts.length > 500 || conflict) return invalid("ambiguous");
    return proof(entry, { jobTitle: p.title, workEmail: p.email });
  }
  const now = Date.now();
  for (const row of rows) {
    if (row.operationId) {
      out.set(row.id, resolve(row));
      continue;
    }
    if (!search) continue;
    let best = 0,
      chosen: Evidence | undefined;
    const addresses = new Set<string>();
    // Prefer coverage of requested fields, then recency. One receipt per
    // row keeps provenance explicit. Never combine conflicting identities.
    for (const operationId of recent.keys()) {
      const found = resolve({ id: row.id, operationId });
      if (found.result.issue || !found.receipt) continue;
      const n = reuse.filter(
        (col) => !evidenceCell(found, col.attribute, col.freshForMinutes, now).issue,
      ).length;
      if (n && found.result.facts.workEmail) addresses.add(found.result.facts.workEmail);
      if (n > best) {
        chosen = found;
        best = n;
      }
    }
    if (addresses.size > 1) out.set(row.id, invalid("ambiguous"));
    else if (chosen) out.set(row.id, chosen);
  }
  return out;
}
