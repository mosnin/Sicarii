import { z } from "zod";
import { domain } from "./domains";
import { OpError } from "@/lib/op-error";
import { catalogCall, catalogDescribe } from "@/lib/research-operations";

export const lookup = z.object({
  mode: z.enum(["source", "enrich"]),
  domain,
  title: z.string().trim().min(1).max(100).optional(),
  fullName: z.string().trim().min(3).max(120).optional(),
  maxCostMicros: z.number().int().positive().max(250000),
});
const text = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 200) : "");
const normalize = (s: string) => s.toLowerCase().normalize("NFC").replace(/\s+/g, " ").trim();
function object(x: unknown): Record<string, unknown> {
  return x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
}

// No inferred identity from the search query, unverifiable profiles, or writes to CRM.
export function candidates(raw: unknown, q: z.infer<typeof lookup>) {
  const data = object(raw);
  const result = object(data.result);
  const content = object(result.output);
  const out = content.data ?? content;
  const rows = Array.isArray(out) ? out : (object(out).people ?? [object(out).person ?? out]);
  const people = [];
  for (const value of Array.isArray(rows) ? rows.slice(0, 20) : []) {
    const row = object(value);
    const name = text(row.full_name ?? row.name);
    const host = text(row.company_domain ?? object(row.company).domain).toLowerCase();
    if (!name || host !== q.domain || (q.fullName && normalize(name) !== normalize(q.fullName))) continue;
    const email = z.email().safeParse(row.work_email ?? row.email);
    people.push({
      name,
      domain: host,
      title: text(row.title ?? row.job_title),
      ...(email.success && email.data.toLowerCase().endsWith("@" + host) ? { email: email.data } : {}),
    });
  }
  return { source: text(result.tool), people, receipt: object(data.receipt), saved: false };
}

export async function prospects(
  userId: string,
  q: z.infer<typeof lookup>,
  port = { catalogDescribe, catalogCall },
) {
  if (q.mode === "enrich" && !q.fullName?.includes(" "))
    throw new OpError("Enrichment requires full name and company domain.");
  const tool = q.mode === "source" ? "treg.people.search" : "treg.people.enrich";
  const info = object(await port.catalogDescribe(userId, tool));
  if (info.id !== tool || info.callable !== true || info.ownAccount || info.async)
    throw new OpError("Treg route not available for a synchronous read.", 409);
  if (typeof info.costMicros === "number" && info.costMicros > q.maxCostMicros)
    throw new OpError("Over approved research ceiling.", 409);
  const args =
    q.mode === "source"
      ? { company_domain: q.domain, title: q.title, limit: 10 }
      : { domain: q.domain, full_name: q.fullName };
  const answer = await port.catalogCall(userId, { tool, arguments: args, maxCostMicros: q.maxCostMicros });
  const data = candidates(answer, q);
  if (
    data.source !== tool ||
    typeof data.receipt.id !== "string" ||
    typeof data.receipt.costMicros !== "number" ||
    data.receipt.costMicros < 0 ||
    data.receipt.costMicros > q.maxCostMicros
  )
    throw new OpError("Research receipt unavailable. Reconcile wallet before retrying.", 502);
  return data;
}
