import { z } from "zod";
import { domain } from "./domains";
import { requestKey } from "./research-ledger";
export const lookup = z.object({
  mode: z.enum(["source", "enrich"]),
  domain,
  requestKey: requestKey.optional(),
  title: z.string().trim().min(1).max(100).optional(),
  fullName: z.string().trim().min(3).max(120).optional(),
  maxCostMicros: z.number().int().positive().max(250000),
});
const text = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 200) : "");
export const normalize = (s: string) => s.toLowerCase().normalize("NFC").replace(/\s+/g, " ").trim();
export function object(x: unknown): Record<string, unknown> {
  return x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
}

// No inferred identity from the search query, unverifiable profiles, or writes to CRM.
export function candidates(raw: unknown, q: z.infer<typeof lookup>) {
  const data = object(raw);
  const result = object(data.result);
  const content = object(result.output);
  const out = Array.isArray(result.output) ? result.output : (content.data ?? content);
  const rows = Array.isArray(out) ? out : (object(out).people ?? [object(out).person ?? out]);
  const possible = new Map<string, { name: string; domain: string; title: string; email?: string }>();
  const conflicting = new Set<string>();
  const owners = new Map<string, string>();
  // Check all returned identities before filtering or clipping the list. An
  // address shared with a different name, even past the visible page, cannot
  // establish the requested person's identity.
  for (const value of Array.isArray(rows) && rows.length <= 1000 ? rows : []) {
    const row = object(value);
    const name = text(row.full_name ?? row.name);
    const host = text(row.company_domain ?? object(row.company).domain).toLowerCase();
    if (!name || host !== q.domain) continue;
    const email = z.email().safeParse(row.work_email ?? row.email);
    const key = normalize(name);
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
      title: text(row.title ?? row.job_title),
      ...(work ? { email: work } : {}),
    });
  }
  const expected = q.fullName ? normalize(q.fullName) : null;
  const people = Array.from(possible, ([key, row]) =>
    conflicting.has(key) || (expected && key !== expected) ? null : row,
  )
    .filter((row) => row !== null)
    .slice(0, 20);
  const receipt = object(data.receipt);
  return {
    source: text(result.tool),
    people,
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
