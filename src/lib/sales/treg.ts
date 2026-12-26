import { z } from "zod";
import { accountArguments, companies, type AccountLookup } from "./account-matches";
import { emailArguments, workEmails, type EmailLookup } from "./work-email";
import { lookup, candidates, fullIdentity, object, researchReceipt } from "./candidates";
export { lookup, candidates };
import { OpError } from "@/lib/op-error";
import { catalogCall, catalogDescribe } from "@/lib/research-operations";

type Port = { catalogDescribe: typeof catalogDescribe; catalogCall: typeof catalogCall };
type Approval = { maxCostMicros: number; requestKey?: string; capAtQuote?: (ceilingMicros: number) => void };
export class QuoteExceeded extends OpError {
  constructor(readonly quotedMicros: number) {
    super("Over approved research ceiling.", 409);
  }
}
type Route =
  | "treg.people.search"
  | "treg.people.enrich"
  | "treg.companies.search"
  | "treg.companies.enrich"
  | "treg.people.email.find"
  | "treg.people.email.verify";

export async function routedRead(
  userId: string,
  tool: Route,
  args: Record<string, unknown>,
  q: Approval,
  port: Port = { catalogDescribe, catalogCall },
) {
  const info = object(await port.catalogDescribe(userId, tool));
  if (
    info.id !== tool ||
    info.callable !== true ||
    info.ownAccount ||
    info.async ||
    (info.kind !== undefined && info.kind !== "routed") ||
    (info.method !== undefined && info.method !== "POST")
  )
    throw new OpError("Treg route not available for a synchronous read.", 409);
  if (typeof info.costMicros !== "number" || !Number.isSafeInteger(info.costMicros) || info.costMicros < 0)
    throw new OpError("No current Treg quote. Check the Admetos catalog before retrying.", 409);
  if (!Number.isSafeInteger(q.maxCostMicros) || q.maxCostMicros < 1 || q.maxCostMicros > 250000)
    throw new OpError("Over approved research ceiling.", 409);
  if (info.costMicros > q.maxCostMicros) throw new QuoteExceeded(info.costMicros);
  // Scheduled work narrows the hold to the current quote. The transport
  // requires a positive integer ceiling even for a zero-price search.
  const maxCostMicros = q.capAtQuote ? Math.max(1, info.costMicros) : q.maxCostMicros;
  q.capAtQuote?.(maxCostMicros);
  const answer = await port.catalogCall(userId, {
    tool,
    arguments: args,
    maxCostMicros,
    ...(q.requestKey ? { requestKey: q.requestKey } : {}),
  });
  const { source, receipt } = researchReceipt(object(answer));
  if (
    source !== tool ||
    typeof receipt.id !== "string" ||
    !receipt.id.trim() ||
    typeof receipt.costMicros !== "number" ||
    !Number.isSafeInteger(receipt.costMicros) ||
    receipt.costMicros < 0 ||
    receipt.costMicros > maxCostMicros
  )
    throw new OpError("Research receipt unavailable. Reconcile wallet before retrying.", 502);
  return answer;
}

export async function prospects(userId: string, q: z.infer<typeof lookup>, port?: Port) {
  if (q.mode === "enrich" && !fullIdentity(q.fullName))
    throw new OpError("Enrichment requires full name and company domain.");
  const tool = q.mode === "source" ? "treg.people.search" : "treg.people.enrich";
  const args =
    q.mode === "source"
      ? {
          company_domain: q.domain,
          ...(q.title ? { title: q.title } : {}),
          ...(q.fullName ? { full_name: q.fullName } : {}),
          limit: q.limit ?? 10,
        }
      : { domain: q.domain, full_name: q.fullName };
  const answer = await routedRead(userId, tool, args, q, port);
  return candidates(answer, q);
}

export async function accounts(userId: string, q: AccountLookup, port?: Port) {
  const route = q.mode === "source" ? "treg.companies.search" : "treg.companies.enrich";
  return companies(await routedRead(userId, route, accountArguments(q), q, port), q);
}
export async function addresses(userId: string, q: EmailLookup, port?: Port) {
  const route = q.mode === "find" ? "treg.people.email.find" : "treg.people.email.verify";
  return workEmails(await routedRead(userId, route, emailArguments(q), q, port), q);
}
