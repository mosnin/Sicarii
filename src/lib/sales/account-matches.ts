import { z } from "zod";
import { displayField, normalize, object, researchReceipt, routedRows } from "./candidates";
import { domain } from "./domains";
import { requestKey } from "./research-ledger";
import { OpError } from "@/lib/op-error";

const safeTerm = z.string().trim().min(2).max(120);
const workforce = z.number().int().min(1).max(100_000_000);
export const accountLookup = z.object({
  mode: z.enum(["source", "enrich"]),
  domain: domain.optional(),
  name: safeTerm.optional(),
  industry: safeTerm.optional(),
  technology: safeTerm.optional(),
  country: z
    .string()
    .trim()
    .regex(/^[a-zA-Z]{2}$/)
    .toUpperCase()
    .optional(),
  employeesMin: workforce.optional(),
  employeesMax: workforce.optional(),
  limit: z.number().int().min(1).max(20).optional(),
  maxCostMicros: z.number().int().positive().max(250000),
  requestKey: requestKey.optional(),
});
export type AccountLookup = z.infer<typeof accountLookup>;
export function accountArguments(q: AccountLookup): Record<string, unknown> {
  if (q.mode === "enrich") {
    if (!q.domain) throw new OpError("Confirm a company by its exact domain.");
    if (q.industry || q.technology || q.country || q.employeesMin || q.employeesMax || q.limit || q.name)
      throw new OpError("Use only the verified domain to enrich a company.");
    return { domain: q.domain };
  }
  if (!q.domain && !q.industry && !q.technology && !q.country)
    throw new OpError("Narrow the search by domain, industry, technology or country.");
  if (q.employeesMin && q.employeesMax && q.employeesMin > q.employeesMax)
    throw new OpError("The minimum headcount exceeds the maximum.");
  return {
    ...(q.domain ? { domain: q.domain } : {}),
    ...(q.name ? { name: q.name } : {}),
    ...(q.industry ? { industry: q.industry } : {}),
    ...(q.technology ? { technology: q.technology } : {}),
    ...(q.country ? { country: q.country } : {}),
    ...(q.employeesMin ? { employees_min: q.employeesMin } : {}),
    ...(q.employeesMax ? { employees_max: q.employeesMax } : {}),
    limit: q.limit ?? 10,
  };
}
export function accountQuery(route: string, input: Record<string, unknown>, maxCostMicros: number) {
  const query = accountLookup.safeParse({
    mode: route === "treg.companies.search" ? "source" : "enrich",
    domain: input.domain,
    name: input.name,
    industry: input.industry,
    technology: input.technology,
    country: input.country,
    employeesMin: input.employees_min,
    employeesMax: input.employees_max,
    limit: input.limit,
    maxCostMicros,
  });
  if (!query.success) return null;
  try {
    const args = accountArguments(query.data);
    if (Object.keys(input).some((k) => !Object.hasOwn(args, k))) return null;
    return query.data;
  } catch {
    return null;
  }
}
export function websiteHost(value: unknown) {
  const site = displayField(value, 2048);
  if (!site || site.includes("\\")) return "";
  try {
    const link = new URL(site.includes("://") ? site : "https://" + site);
    if (!["https:", "http:"].includes(link.protocol) || link.username || link.password || link.port)
      return "";
    return link.hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}
type Account = { name: string; domain: string; industry?: string; employees?: string; country?: string };
function headcount(value: unknown) {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 100_000_000)
    return String(value);
  const field = displayField(value, 40);
  return /^\d[\d,]*(?:\s*-\s*\d[\d,]*|\+)?$/.test(field) ? field : "";
}

// A domain collision between two different names is unresolved even when
// one name happens to match a filter. Never merge identities by rank.
export function companies(raw: unknown, q: AccountLookup) {
  const data = object(raw);
  const rows = routedRows(object(data.result).output, "companies", "company");
  const records = new Map<string, Account>();
  const excluded = new Set<string>();
  for (const value of rows) {
    const row = object(value);
    const name = displayField(row.name, 160);
    const checked = domain.safeParse(row.domain);
    if (!name || !checked.success) continue;
    const host = checked.data;
    if (q.domain && q.domain !== host) continue;
    const before = records.get(host);
    if (
      (row.website != null && websiteHost(row.website) !== host) ||
      (before && normalize(before.name) !== normalize(name))
    ) {
      excluded.add(host);
      continue;
    }
    const account: Account = { name, domain: host };
    const industry = displayField(row.industry, 120);
    const employees = headcount(row.employees);
    const country = displayField(row.country, 80);
    if (industry) account.industry = industry;
    if (employees) account.employees = employees;
    if (country) account.country = country;
    if (before) {
      for (const key of ["industry", "employees", "country"] as const) {
        if (before[key] !== account[key]) delete before[key];
      }
    } else records.set(host, account);
  }
  const matches = Array.from(records.values()).filter(
    (row) => !excluded.has(row.domain) && (!q.name || normalize(row.name) === normalize(q.name)),
  );
  return { ...researchReceipt(data), companies: matches.slice(0, q.mode === "source" ? (q.limit ?? 10) : 1) };
}

export const accountDescription =
  "Treg company research. Source by industry, technology, ISO country or domain. Enrich by exact domain only. Use approved maxCostMicros and a stable requestKey. Review only.";
