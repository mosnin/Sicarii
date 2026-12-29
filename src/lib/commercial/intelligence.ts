// Account evidence and analysis. Enrichment and outbound execution stay outside this module.
export interface Signal { kind: "pricing_page" | "demo_form" | "funding" | "job_change" | "hiring" | "usage_spike" | "competitor_renewal" | "category_search" | "event_attendance" | "ad_spend"; at: string; weight?: number; sourceUrl?: string }

const SIGNAL_WEIGHT: Record<Signal["kind"], { w: number; halfLifeDays: number }> = {
  demo_form: { w: 100, halfLifeDays: 2 }, pricing_page: { w: 40, halfLifeDays: 3 }, usage_spike: { w: 35, halfLifeDays: 7 },
  competitor_renewal: { w: 45, halfLifeDays: 30 }, funding: { w: 30, halfLifeDays: 21 }, job_change: { w: 25, halfLifeDays: 30 },
  hiring: { w: 20, halfLifeDays: 21 }, category_search: { w: 15, halfLifeDays: 7 }, event_attendance: { w: 15, halfLifeDays: 10 }, ad_spend: { w: 10, halfLifeDays: 14 },
};

export interface ProspectLead { id: string; accountId: string; name: string; title?: string; signals: Signal[]; icpFit?: number; lastTouchedAt?: string }

/** Rank leads by time-decayed, weighted signals × ICP fit; recently-touched leads cool down. */
export function prioritize(leads: ProspectLead[], now: Date) {
  return leads.map((l) => {
    const score = l.signals.reduce((a, s) => {
      const cfg = SIGNAL_WEIGHT[s.kind];
      const ageDays = (now.getTime() - new Date(s.at).getTime()) / 86_400_000;
      return a + (s.weight ?? cfg.w) * 0.5 ** (Math.max(0, ageDays) / cfg.halfLifeDays);
    }, 0) * (l.icpFit ?? 1);
    const cooldown = l.lastTouchedAt && now.getTime() - new Date(l.lastTouchedAt).getTime() < 2 * 86_400_000 ? 0.3 : 1;
    const top = [...l.signals].sort((a, b) => SIGNAL_WEIGHT[b.kind].w - SIGNAL_WEIGHT[a.kind].w)[0];
    return { lead: l, score: Number((score * cooldown).toFixed(2)), why: top ? `${top.kind.replace(/_/g, " ")} (${top.at.slice(0, 10)})` : "no signals" };
  }).sort((a, b) => b.score - a.score);
}

export interface AccountFact { id: string; accountId: string; text: string; topic: string; sourceUrl?: string; speaker?: string; observedAt: string; confidence: "verified" | "stated" | "inferred" }

/** Shared memory per account: what one stakeholder said informs the call to another, with provenance. */
export class AccountGraph {
  private facts = new Map<string, AccountFact[]>();
  private people = new Map<string, Array<{ id: string; name: string; role: string; stance?: "champion" | "neutral" | "blocker"; lastContactAt?: string }>>();
  add(f: Omit<AccountFact, "id">): AccountFact {
    const list = this.facts.get(f.accountId) ?? [];
    const dup = list.find((x) => x.topic === f.topic && x.text.toLowerCase() === f.text.toLowerCase());
    if (dup) return dup;
    const fact = { ...f, id: `af_${list.length + 1}` };
    this.facts.set(f.accountId, [...list, fact]);
    return fact;
  }
  person(accountId: string, p: { id: string; name: string; role: string; stance?: "champion" | "neutral" | "blocker"; lastContactAt?: string }) {
    const list = (this.people.get(accountId) ?? []).filter((x) => x.id !== p.id);
    this.people.set(accountId, [...list, p]);
  }
  factsFor(accountId: string) { return [...(this.facts.get(accountId) ?? [])].sort((a, b) => b.observedAt.localeCompare(a.observedAt)); }
  peopleOf(accountId: string) { return this.people.get(accountId) ?? []; }
  /** Prompt section: "what we already know about this account" (never re-ask these). */
  context(accountId: string, max = 8) {
    const fs = this.factsFor(accountId).slice(0, max);
    return fs.length ? `What we already know about this account (don't re-ask; cite naturally):\n${fs.map((f) => `- ${f.text}${f.speaker ? ` (${f.speaker})` : ""}`).join("\n")}` : "";
  }
}

/** A sourced 3-bullet brief per stakeholder; facts used for one person's hook are not reused for a colleague's. */
export function buildBrief(graph: AccountGraph, accountId: string, person: { id: string; name: string; role: string }, usedFactIds: Set<string> = new Set()) {
  const roleTopics: Record<string, string[]> = { finance: ["budget", "pricing", "renewal", "cost"], security: ["security", "compliance", "soc2", "gdpr"], revops: ["crm", "pipeline", "stack", "process"], executive: ["growth", "funding", "hiring", "strategy"] };
  const roleKey = Object.keys(roleTopics).find((k) => new RegExp(k === "executive" ? "ceo|cfo|coo|vp|chief|head" : k, "i").test(person.role)) ?? "executive";
  const facts = graph.factsFor(accountId).filter((f) => f.confidence !== "inferred" && (f.sourceUrl || f.speaker));
  const ranked = [...facts.filter((f) => roleTopics[roleKey]!.some((t) => f.topic.includes(t) || f.text.toLowerCase().includes(t))), ...facts].filter((f, i, a) => a.indexOf(f) === i && !usedFactIds.has(f.id));
  const pick = ranked.slice(0, 3);
  pick.forEach((f) => usedFactIds.add(f.id));
  return {
    person: person.name,
    bullets: pick.map((f) => ({ text: f.text, source: f.sourceUrl ?? `said by ${f.speaker}`, observedAt: f.observedAt })),
    hook: pick[0] ? `Opening angle for ${person.name}: ${pick[0].text}` : null, // null → generic opener; never invent a finding
  };
}
