import { z } from "zod";
import { domain } from "./domains";
import { requestKey } from "./research-ledger";
export const lookup = z.object({
  mode: z.enum(["source", "enrich"]),
  domain,
  requestKey: requestKey.optional(),
  limit: z.number().int().min(1).max(20).optional(),
  title: z.string().trim().min(1).max(100).optional(),
  fullName: z.string().trim().min(3).max(120).optional(),
  maxCostMicros: z.number().int().positive().max(250000),
});
// Never truncate a provider identifier into an apparent match. Limit free
// text as well. Direction overrides and controls have no role in these fields.
export function displayField(value: unknown, max = 200) {
  if (typeof value !== "string") return "";
  const field = value.trim().normalize("NFC");
  if (field.length > max || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(field)) return "";
  return field;
}
export const normalize = (s: string) => s.toLowerCase().normalize("NFC").replace(/\s+/g, " ").trim();
export function object(x: unknown): Record<string, unknown> {
  return x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
}

export function routedOutput(value: unknown) {
  // Admetos Research retains the Treg response inside result.output.
  // If the canonical output is missing or null, never fall back to raw.
  const envelope = object(value);
  if (Object.hasOwn(envelope, "output")) return envelope.output;
  if (Object.hasOwn(envelope, "raw") || Object.hasOwn(envelope, "_treg")) return null;
  return Object.hasOwn(envelope, "data") ? envelope.data : value;
}

export function routedRows(value: unknown, plural: string, single: string) {
  const out = routedOutput(value);
  const row = object(out);
  const rows = Array.isArray(out)
    ? out
    : Object.hasOwn(row, plural)
      ? row[plural]
      : [Object.hasOwn(row, single) ? row[single] : out];
  return Array.isArray(rows) && rows.length <= 1000 ? rows : [];
}

export function researchReceipt(data: Record<string, unknown>) {
  const receipt = object(data.receipt);
  return {
    source: displayField(object(data.result).tool),
    receipt: { id: receipt.id, costMicros: receipt.costMicros },
    saved: false,
    ...(typeof data.operationId === "string"
      ? {
          operationId: data.operationId,
          replayed: data.replayed === true,
          reviewUntil: data.reviewUntil ?? null,
        }
      : {}),
    ...(data.outputUnavailable === true ? { outputUnavailable: true } : {}),
  };
}

export const fullIdentity = (value?: string) =>
  !!value &&
  !!displayField(value, 120) &&
  normalize(value)
    .split(" ")
    .filter((p) => /\p{L}/u.test(p)).length >= 2;

// No inferred identity from the search query, unverifiable profiles, or writes to CRM.
export function candidates(raw: unknown, q: z.infer<typeof lookup>) {
  const data = object(raw);
  const result = object(data.result);
  const rows = routedRows(result.output, "people", "person");
  const possible = new Map<string, { name: string; domain: string; title: string; email?: string }>();
  const conflicting = new Set<string>();
  const owners = new Map<string, string>();
  // Check all returned identities before filtering or clipping the list. An
  // address shared with a different name, even past the visible page, cannot
  // establish the requested person's identity.
  for (const value of rows) {
    const row = object(value);
    const company = object(row.company);
    const name = displayField(row.full_name ?? row.name, 120);
    const host = displayField(row.company_domain ?? company.domain, 253).toLowerCase();
    if (!name || host !== q.domain) continue;
    const key = normalize(name);
    if (
      (company.domain != null && displayField(company.domain, 253).toLowerCase() !== host) ||
      (row.name != null && normalize(displayField(row.name, 120)) !== key)
    ) {
      conflicting.add(key);
      continue;
    }
    const email = z
      .email()
      .max(254)
      .safeParse(displayField(row.work_email ?? row.email, 254));
    const work =
      email.success && email.data.toLowerCase().endsWith("@" + host) ? email.data.toLowerCase() : undefined;
    const prior = possible.get(key);
    if (prior && prior.email !== work) conflicting.add(key);
    if (work) {
      const owner = owners.get(work);
      if (owner && owner !== key) {
        conflicting.add(owner);
        conflicting.add(key);
      }
      owners.set(work, key);
    }
    possible.set(key, {
      name,
      domain: host,
      title: displayField(row.title ?? row.job_title),
      ...(work ? { email: work } : {}),
    });
  }
  const expected = q.fullName ? normalize(q.fullName) : null;
  const people = Array.from(possible, ([key, row]) =>
    conflicting.has(key) ||
    (q.mode === "enrich" && !fullIdentity(q.fullName)) ||
    (expected && key !== expected)
      ? null
      : row,
  )
    .filter((row) => row !== null)
    .slice(0, q.mode === "source" ? (q.limit ?? 20) : 1);
  return { ...researchReceipt(data), people };
}
