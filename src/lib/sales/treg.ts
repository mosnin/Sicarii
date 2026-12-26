import { z } from "zod";
import { lookup, candidates, object } from "./candidates";
export { lookup, candidates };
import { OpError } from "@/lib/op-error";
import { catalogCall, catalogDescribe } from "@/lib/research-operations";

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
  const answer = await port.catalogCall(userId, {
    tool,
    arguments: args,
    maxCostMicros: q.maxCostMicros,
    ...(q.requestKey ? { requestKey: q.requestKey } : {}),
  });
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
