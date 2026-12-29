import { z } from "zod";
import { OpError } from "@/lib/op-error";
import { domain } from "./domains";
import { requestKey } from "./research-ledger";
import { displayField, fullIdentity, normalize, object, routedOutput, researchReceipt } from "./candidates";

export const emailLookup = z.object({
  mode: z.enum(["find", "verify"]),
  domain: domain.optional(),
  fullName: z.string().trim().min(3).max(120).optional(),
  email: z.email().max(254).toLowerCase().optional(),
  maxCostMicros: z.number().int().positive().max(250000),
  requestKey: requestKey.optional(),
});
export type EmailLookup = z.infer<typeof emailLookup>;
export function emailArguments(q: EmailLookup): Record<string, string> {
  if (q.mode === "find") {
    if (!q.domain || !q.fullName || !fullIdentity(q.fullName) || q.email)
      throw new OpError("Supply the full name and exact company domain for a work address.");
    return { domain: q.domain, full_name: q.fullName };
  }
  if (!q.email || q.domain || q.fullName || !domain.safeParse(q.email.split("@")[1]).success)
    throw new OpError("Supply only the known work address to verify.");
  return { email: q.email };
}
export function emailQuery(route: string, input: Record<string, unknown>, maxCostMicros: number) {
  const query = emailLookup.safeParse({
    mode: route === "treg.people.email.find" ? "find" : "verify",
    domain: input.domain,
    fullName: input.full_name,
    email: input.email,
    maxCostMicros,
  });
  if (!query.success) return null;
  try {
    const args = emailArguments(query.data);
    return Object.keys(input).some((key) => !Object.hasOwn(args, key)) ? null : query.data;
  } catch {
    return null;
  }
}
export type DeliveryVerdict = "valid" | "invalid" | "catch_all" | "unknown";
export function deliveryVerdict(value: unknown, address: string): DeliveryVerdict {
  const row = object(value);
  if (row.email != null && displayField(row.email, 254).toLowerCase() !== address) return "unknown";
  const status = displayField(row.status, 48).toLowerCase().replace(/[ -]/g, "_");
  if (["accept_all", "catch_all", "catchall"].includes(status)) return "catch_all";
  if (row.valid === true && status === "valid") return "valid";
  if (row.valid === false && status === "invalid") return "invalid";
  return "unknown";
}

export function workEmails(raw: unknown, q: EmailLookup) {
  const data = object(raw);
  const row = object(routedOutput(object(data.result).output));
  const people: { name: string; domain: string; email: string; title: string }[] = [];
  const base = { ...researchReceipt(data), people };
  if (q.mode === "verify" && q.email) {
    const status = deliveryVerdict(row, q.email);
    return { ...base, verification: { email: q.email, status } };
  }
  const name = displayField(row.full_name, 120);
  const first = displayField(row.first_name, 120),
    last = displayField(row.last_name, 120);
  const joined = first && last ? displayField(first + " " + last, 120) : "";
  const returned = name || joined;
  const email = z.email().max(254).safeParse(displayField(row.email, 254).toLowerCase());
  const confident =
    typeof row.confidence === "number" &&
    Number.isFinite(row.confidence) &&
    row.confidence >= 0 &&
    row.confidence <= 1;
  // Never synthesize a person's name from the query. A route can return
  // only an email, or a name collision, even for an exact-domain lookup.
  if (
    q.mode !== "find" ||
    !q.domain ||
    !q.fullName ||
    !fullIdentity(returned) ||
    normalize(returned) !== normalize(q.fullName) ||
    (name && joined && normalize(joined) !== normalize(name)) ||
    (first && !joined && !normalize(returned).startsWith(normalize(first) + " ")) ||
    (last && !joined && !normalize(returned).endsWith(" " + normalize(last))) ||
    (row.company_domain != null && displayField(row.company_domain, 253).toLowerCase() !== q.domain) ||
    (row.domain != null && displayField(row.domain, 253).toLowerCase() !== q.domain) ||
    !email.success ||
    !email.data.endsWith("@" + q.domain) ||
    (row.confidence != null && !confident) ||
    row.confidence === 0 ||
    row.verified !== true
  )
    return base;
  people.push({ name: returned, domain: q.domain, email: email.data, title: "" });
  return { ...base, providerChecked: true, ...(confident ? { confidence: row.confidence as number } : {}) };
}

export type MailPreview = ReturnType<typeof workEmails>;
export function emailOutput(value: MailPreview) {
  if ("verification" in value && value.verification) {
    const status = value.verification.status;
    return { status, valid: status === "valid" ? true : status === "invalid" ? false : null };
  }
  const person = value.people[0];
  return person
    ? {
        full_name: person.name,
        email: person.email,
        verified: true,
        ...("confidence" in value ? { confidence: value.confidence } : {}),
      }
    : null;
}

export const emailDescription =
  "Treg work email. Find with fullName and company domain or verify a known email. Use approved maxCostMicros and a stable requestKey per call. No outreach permission.";
