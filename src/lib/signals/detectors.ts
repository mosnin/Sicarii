/**
 * The three signal detectors. Each takes the record and what it can read
 * through a port, and proposes candidates; none writes anything. Pure apart
 * from the ports, so each runs offline against a fake (tests/signals.test.ts).
 *
 *   scalar      Scalar's own activity on a contact: inbound email and social
 *               messages (reply), completed calls (meeting), a deal being
 *               worked (intent). Already the contact's own records, so the
 *               identity is not in question.
 *   graph       The Admetos Graph (ADR 0067): records other products hold
 *               about the same person or company. A record joins only by a
 *               `same_as` the owning product stated, or by name AND company
 *               (a person) or name AND domain (a company) matching exactly.
 *   enrichment  The enrichment provider's company facts (funding, hiring,
 *               tech stack), attached only when the provider names the same
 *               company at the same domain.
 */

import { formatUrn } from "@/lib/admetos/objects";

import {
  normalizeDomain,
  sameCompany,
  sameDomain,
  sameName,
  type SignalCandidate,
  type SignalKind,
  type SignalTarget,
} from "./core";

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function targetUrn(t: SignalTarget): string {
  return formatUrn(t.type === "contact" ? "contact" : "company", t.id);
}

// ── Scalar's own data ────────────────────────────────────────────────────

export interface ContactActivity {
  emails: { id: string; direction: "INBOUND" | "OUTBOUND"; sentAt: Date | null; createdAt: Date }[];
  social: { id: string; channel: string; direction: "INBOUND" | "OUTBOUND"; sentAt: Date | null; createdAt: Date }[];
  calls: { id: string; status: string | null; durationSec: number | null; startedAt: Date | null; createdAt: Date }[];
  deals: { id: string; stage: string; lastActivityAt: Date | null; pipelineName: string }[];
}

const CHANNEL_WORDS: Record<string, string> = { LINKEDIN: "LinkedIn", X: "X", INSTAGRAM: "Instagram", FACEBOOK: "Facebook", OTHER: "a social channel" };

/** Replies, meetings and deals being worked, from the contact's own records. */
export function detectFromScalar(target: SignalTarget, a: ContactActivity): SignalCandidate[] {
  if (target.type !== "contact") return [];
  const conversation = formatUrn("conversation", target.id);
  const out: SignalCandidate[] = [];
  for (const e of a.emails) {
    if (e.direction !== "INBOUND") continue;
    out.push({ kind: "REPLY", title: "Replied by email", source: conversation, detector: "scalar", observedAt: e.sentAt ?? e.createdAt, ref: `email:${e.id}` });
  }
  for (const m of a.social) {
    if (m.direction !== "INBOUND") continue;
    out.push({
      kind: "REPLY",
      title: `Replied on ${CHANNEL_WORDS[m.channel] ?? "a social channel"}`,
      source: conversation,
      detector: "scalar",
      observedAt: m.sentAt ?? m.createdAt,
      ref: `social:${m.id}`,
    });
  }
  for (const c of a.calls) {
    if ((c.status ?? "").toLowerCase() !== "completed" || !c.durationSec || c.durationSec < 60) continue;
    out.push({ kind: "MEETING", title: "Spoke on a call", source: conversation, detector: "scalar", observedAt: c.startedAt ?? c.createdAt, ref: `call:${c.id}` });
  }
  for (const d of a.deals) {
    if ((d.stage !== "ENGAGING" && d.stage !== "REPLYING") || !d.lastActivityAt) continue;
    out.push({
      kind: "INTENT",
      title: clip(`Engaged in ${d.pipelineName.trim() || "a pipeline"}`, 200),
      source: formatUrn("deal", d.id),
      detector: "scalar",
      observedAt: d.lastActivityAt,
      // One per deal per day of activity, so a deal worked all month is not one signal per edit.
      ref: `deal:${d.id}:${d.lastActivityAt.toISOString().slice(0, 10)}`,
    });
  }
  return out;
}

// ── The Admetos Graph ────────────────────────────────────────────────────

/** The card fields the Graph returns that the detector reads (ObjectCard in @admetos/contracts). */
export interface GraphCard {
  is: string;
  title?: string;
  email?: string;
  org?: string;
  domain?: string;
}
export interface GraphRecord {
  urn: string;
  app: string;
  kind: string;
  card: GraphCard;
  time: string;
}
/** GraphNode in platform apps/events/src/node.ts. */
export interface GraphNode {
  id: string;
  urns: string[];
  card?: GraphCard;
  records: GraphRecord[];
}
export interface Neighbourhood {
  root: string;
  nodes: (GraphNode & { depth: number })[];
  truncated: boolean;
}

/** The three Graph reads, bound to one org. Each throws when the Graph cannot answer. */
export interface GraphReader {
  node(urn: string): Promise<GraphNode | null>;
  neighbours(urn: string, depth: number): Promise<Neighbourhood>;
  search(q: { is: "person" | "organization"; q: string; limit: number }): Promise<GraphNode[]>;
}

const APP_WORDS: Record<string, string> = { tellme: "TellMe", marketer: "Marketer", podium: "Podium", operate: "Operate", glove: "Glove" };
const appWord = (app: string) => APP_WORDS[app] ?? app.charAt(0).toUpperCase() + app.slice(1);
/** Apps whose records about a person or company say they are interested: a form answered, a campaign engaged. */
const INTENT_APPS = new Set(["tellme", "marketer", "glove"]);

function newest(records: readonly GraphRecord[]): Date | null {
  let best: number | null = null;
  for (const r of records) {
    const t = Date.parse(r.time);
    if (Number.isFinite(t) && (best === null || t > best)) best = t;
  }
  return best === null ? null : new Date(best);
}

/** Whether a Graph record from another product is the contact, by name AND company (or the exact email). */
export function personMatches(card: GraphCard, t: Extract<SignalTarget, { type: "contact" }>): boolean {
  if (card.is !== "person" || !sameName(card.title, t.name)) return false;
  const email = t.email?.trim().toLowerCase();
  if (email && card.email && card.email.trim().toLowerCase() === email) return true;
  return sameCompany(card.org, t.company);
}

/** Whether a Graph record from another product is the company, by name AND domain. */
export function companyMatches(card: GraphCard, t: Extract<SignalTarget, { type: "company" }>): boolean {
  return card.is === "organization" && sameCompany(card.title, t.name) && t.domain !== null && sameDomain(card.domain, t.domain);
}

/**
 * Signals from what other products hold about the record. Graph failures
 * propagate: the caller reports the Graph as unavailable rather than as
 * having found nothing.
 */
export async function detectFromGraph(target: SignalTarget, graph: GraphReader): Promise<SignalCandidate[]> {
  const own = targetUrn(target);
  const out: SignalCandidate[] = [];
  const identities = new Set<string>([own]);

  // The record's own node: whatever other products joined to it with same_as.
  const node = await graph.node(own);
  if (node) for (const u of node.urns) identities.add(u);

  if (target.type === "contact" && node && target.company) {
    for (const r of node.records) {
      if (r.app === "scalar" || r.card.is !== "person" || !sameName(r.card.title, target.name)) continue;
      const org = r.card.org?.trim();
      const at = Date.parse(r.time);
      if (!org || sameCompany(org, target.company) || !Number.isFinite(at)) continue;
      out.push({
        kind: "JOB_CHANGE",
        title: clip(`Now at ${org}`, 200),
        source: r.urn,
        detector: "graph",
        observedAt: new Date(at),
        ref: `${r.urn}:${org.toLowerCase()}`,
      });
    }
  }

  // Records no product joined, matched by name AND company, or name AND domain.
  if (target.type === "contact" && target.name) {
    for (const n of await graph.search({ is: "person", q: target.name, limit: 10 })) {
      if (n.records.some((r) => r.app !== "scalar" && personMatches(r.card, target))) identities.add(n.id);
    }
  }
  if (target.type === "company" && normalizeDomain(target.domain)) {
    for (const n of await graph.search({ is: "organization", q: target.name, limit: 10 })) {
      if (n.records.some((r) => r.app !== "scalar" && companyMatches(r.card, target))) identities.add(n.id);
    }
  }

  const seen = new Set<string>();
  for (const urn of identities) {
    const hood = await graph.neighbours(urn, 1);
    for (const n of hood.nodes) {
      if (n.depth === 0 || seen.has(n.id)) continue;
      seen.add(n.id);
      const foreign = n.records.filter((r) => r.app !== "scalar");
      const at = newest(foreign);
      if (!at || foreign.length === 0) continue;
      const is = n.card?.is ?? foreign[0]!.card.is;
      if (is === "meeting") {
        out.push({ kind: "MEETING", title: `Met in ${appWord(foreign[0]!.app)}`, source: n.id, detector: "graph", observedAt: at, ref: n.id });
      } else if (is !== "person" && is !== "organization" && is !== "agent") {
        const app = foreign.find((r) => INTENT_APPS.has(r.app))?.app;
        if (app) out.push({ kind: "INTENT", title: `Engaged in ${appWord(app)}`, source: n.id, detector: "graph", observedAt: at, ref: n.id });
      }
    }
  }
  return out;
}

// ── The enrichment provider ──────────────────────────────────────────────

export interface CompanyFact {
  kind: Extract<SignalKind, "FUNDING" | "HIRING" | "TECH_STACK">;
  title: string;
  /** Where the provider says it saw this, when it does. */
  url?: string | null;
  observedAt: Date;
  /** Stable for the same fact: a round, a role, a stack. */
  ref: string;
  /** The company the provider says the fact is about. */
  subject: { name?: string | null; domain?: string | null };
}

/** The enrichment provider, behind a port: the Explorium adapter in production, a fake in tests. */
export interface EnrichmentSource {
  name: string;
  facts(company: { name: string; domain: string }): Promise<CompanyFact[]>;
}

/** Company facts, each attached only when the provider names the same company at the same domain. */
export async function detectFromEnrichment(target: SignalTarget, source: EnrichmentSource): Promise<SignalCandidate[]> {
  if (target.type !== "company") return [];
  const domain = normalizeDomain(target.domain);
  if (!domain) return [];
  const own = targetUrn(target);
  const out: SignalCandidate[] = [];
  for (const f of await source.facts({ name: target.name, domain })) {
    if (!sameDomain(f.subject.domain, domain) || !sameCompany(f.subject.name, target.name)) continue;
    let url: string | null = null;
    try {
      url = f.url && new URL(f.url).protocol === "https:" ? f.url : null;
    } catch {
      url = null;
    }
    out.push({ kind: f.kind, title: f.title, source: url ?? own, detector: "enrichment", observedAt: f.observedAt, ref: `${source.name}:${f.ref}` });
  }
  return out;
}
