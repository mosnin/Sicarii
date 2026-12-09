// Discovery estimate: the worst-case credit cost of a discovery request,
// computed from CREDIT_COSTS BEFORE anything runs. Spends nothing.
// Credits are only ever charged on a hit, so the real cost is at most this.

import { prisma } from "@/lib/prisma";
import { CREDIT_COSTS, type CreditAction } from "@/lib/credits";
import { VERIFY_CREDIT_ACTION } from "@/lib/prospecting/email-status";

export type DiscoveryKind = "find_companies" | "maps_leads" | "swarm";

export interface EstimateInput {
  kind: DiscoveryKind;
  count?: number; // companies per search (per angle for a swarm)
  angles?: number; // swarm only
  contactsPerCompany?: number; // decision makers to enrich per company (0 to 2)
  enrich?: ("email" | "phone" | "linkedin")[];
  verify?: boolean; // verify each found email
}

export interface EstimateLine {
  action: string;
  unitCredits: number;
  quantity: number;
  credits: number;
  note: string;
}

export function estimateLines(input: EstimateInput): { lines: EstimateLine[]; maxCredits: number; maxCompanies: number } {
  const lines: EstimateLine[] = [];
  const line = (action: CreditAction, quantity: number, note: string) => {
    if (quantity <= 0) return;
    const unit = CREDIT_COSTS[action];
    lines.push({ action, unitCredits: unit, quantity, credits: unit * quantity, note });
  };
  let maxCompanies: number;
  if (input.kind === "maps_leads") {
    maxCompanies = Math.min(Math.max(input.count ?? 12, 1), 20);
    line("maps_leads", 1, `One local search, up to ${maxCompanies} businesses (charged only if it returns any).`);
  } else if (input.kind === "swarm") {
    const angles = Math.min(Math.max(input.angles ?? 6, 1), 12);
    const per = Math.min(Math.max(input.count ?? 10, 1), 25);
    maxCompanies = angles * per;
    line("find_companies", angles, `${angles} search angles, each charged only if it returns companies.`);
  } else {
    maxCompanies = Math.min(Math.max(input.count ?? 10, 1), 25);
    line("find_companies", 1, `One company search, up to ${maxCompanies} companies (charged only if it returns any).`);
  }
  const people = Math.min(Math.max(input.contactsPerCompany ?? 0, 0), 2) * maxCompanies;
  for (const field of new Set(input.enrich ?? [])) {
    line(field, people, `Find ${field} for up to ${people} people (charged per hit).`);
  }
  if (input.verify && people > 0) line(VERIFY_CREDIT_ACTION, people, `Verify up to ${people} emails (charged per definite answer).`);
  lines.push({ action: "find_team", unitCredits: 0, quantity: maxCompanies, credits: 0, note: "Reading team pages and learning address formats is free." });
  return { lines, maxCredits: lines.reduce((n, l) => n + l.credits, 0), maxCompanies };
}

export async function estimateDiscovery(userId: string, input: EstimateInput) {
  const est = estimateLines(input);
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { creditsRemaining: true } });
  const balance = user?.creditsRemaining ?? 0;
  return { ...est, balance, enough: balance >= est.maxCredits, note: "Worst case: every search and lookup hits. Misses are never charged." };
}
