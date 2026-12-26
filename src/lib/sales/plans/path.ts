import { fullIdentity, normalize } from "../candidates";
import type { Spec } from "./spec";

type Company = { domain: string; name: string; industry?: string; country?: string };
type Person = { domain: string; name: string; title: string; email?: string };
export type Evidence = { companies: Company[] } | { people: Person[] };
type Route = "treg.companies.search" | "treg.companies.enrich" | "treg.people.search" | "treg.people.enrich";
export type Action = { slot: string; tool: Route; args: Record<string, string | number> };
export type Review = { slot: string; profiles: number };
type Result = { action: Action | null; companies: number; people: number; reviews: Review[] };

// Slots come from the original, filtered provider order. Never renumber
// remaining candidates after a suppression, withdrawal or retry. Spread
// checks across accounts before buying a second profile at the same firm.
export function path(q: Spec, observed: Map<string, Evidence>, blocked: Set<string>): Result {
  const available = (domain: string, email?: string) =>
    !blocked.has(domain) && (!email || !blocked.has(email));
  const cohort = (a: Company) =>
    (!q.country || normalize(a.country ?? "") === normalize(q.country)) &&
    (!q.industry || normalize(a.industry ?? "") === normalize(q.industry));
  const result: Result = { action: null, companies: 0, people: 0, reviews: [] };
  // Buy the first usable profile for an already confirmed account before
  // opening another. With a small budget a purely level-order traversal
  // could spend everything on accounts and leave zero qualified people.
  let priority = Infinity;
  const need = (slot: string, tool: Route, args: Action["args"], rank = 1) => {
    if (rank < priority) {
      result.action = { slot, tool, args };
      priority = rank;
    }
  };
  const fields = (slot: string) => {
    const value = observed.get(slot);
    return value && "companies" in value ? value.companies : [];
  };
  const contacts = (slot: string) => {
    const value = observed.get(slot);
    return value && "people" in value ? value.people : [];
  };
  if (!q.domain && !observed.has("market")) {
    need("market", "treg.companies.search", {
      industry: q.industry!,
      ...(q.country ? { country: q.country } : {}),
      limit: q.accounts,
    });
    return result;
  }
  const targets: Company[] = q.domain
    ? [{ domain: q.domain, name: "" }]
    : fields("market").slice(0, q.accounts);
  const companies = new Map<number, Company>();
  const seen = new Set<string>();
  const people = new Map<number, Person[]>();
  const accepted = new Map<number, number>();
  for (const [i, target] of targets.entries()) {
    const { domain } = target;
    if (!available(domain) || seen.has(domain) || !cohort(target)) continue;
    seen.add(domain);
    const slot = "company." + i;
    if (!observed.has(slot)) {
      need(slot, "treg.companies.enrich", { domain });
      continue;
    }
    const output = fields(slot);
    const row = output[0];
    if (
      output.length !== 1 ||
      row.domain !== domain ||
      !row.name ||
      !cohort(row) ||
      (target.name && normalize(target.name) !== normalize(row.name))
    )
      continue;
    companies.set(i, row);
  }
  result.companies = companies.size;
  for (const [i, company] of companies) {
    accepted.set(i, 0);
    if (!q.people) continue;
    const slot = "people." + i;
    if (!observed.has(slot)) {
      need(
        slot,
        "treg.people.search",
        { company_domain: company.domain, title: q.title!, limit: q.people },
        0,
      );
      continue;
    }
    people.set(i, contacts(slot).slice(0, q.people));
  }
  for (let j = 0; j < q.people; j++) {
    for (const [i, rows] of people) {
      const p = rows[j];
      if (
        !p ||
        p.domain !== companies.get(i)?.domain ||
        !available(p.domain, p.email) ||
        !fullIdentity(p.name) ||
        normalize(p.title) !== normalize(q.title!)
      )
        continue;
      if (q.enrich) {
        const slot = "profile." + i + "." + j;
        if (!observed.has(slot)) {
          need(
            slot,
            "treg.people.enrich",
            { domain: p.domain, full_name: p.name },
            accepted.get(i) === 0 ? 0 : 2,
          );
          continue;
        }
        const output = contacts(slot);
        const exact = output[0];
        if (
          output.length !== 1 ||
          exact.domain !== p.domain ||
          normalize(exact.name) !== normalize(p.name) ||
          normalize(exact.title) !== normalize(q.title!) ||
          !available(exact.domain, exact.email) ||
          (p.email && exact.email && exact.email !== p.email)
        )
          continue;
      }
      accepted.set(i, accepted.get(i)! + 1);
      result.people++;
    }
  }
  for (const [i, profiles] of accepted) {
    if (!q.people || profiles > 0) result.reviews.push({ slot: "company." + i, profiles });
  }
  return result;
}
