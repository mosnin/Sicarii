/**
 * Signals: scored, verified facts about a contact or a company. Pure: no
 * Prisma, no network, so every rule here runs offline (tests/signals.test.ts).
 *
 * THE ACCURACY RULE (CLAUDE.md, AGENTS.md): a signal from outside Scalar is
 * attached only when the name AND the company match the record, or when the
 * owning product stated the identity itself (a `same_as` link on the Admetos
 * Graph). A partial or fuzzy match attaches nothing. No signal beats a wrong
 * one.
 */

export const SIGNAL_KINDS = ["JOB_CHANGE", "FUNDING", "HIRING", "TECH_STACK", "INTENT", "REPLY", "MEETING"] as const;
export type SignalKind = (typeof SIGNAL_KINDS)[number];

/** The kinds as agents write them over MCP. */
export const SIGNAL_KIND_NAMES: Record<SignalKind, string> = {
  JOB_CHANGE: "job_change",
  FUNDING: "funding",
  HIRING: "hiring",
  TECH_STACK: "tech_stack",
  INTENT: "intent",
  REPLY: "reply",
  MEETING: "meeting",
};

export const SIGNAL_KIND_LABELS: Record<SignalKind, string> = {
  JOB_CHANGE: "Job change",
  FUNDING: "Funding",
  HIRING: "Hiring",
  TECH_STACK: "Tech stack",
  INTENT: "Intent",
  REPLY: "Reply",
  MEETING: "Meeting",
};

export function kindFromName(name: string): SignalKind | null {
  const hit = (Object.entries(SIGNAL_KIND_NAMES) as [SignalKind, string][]).find(([, n]) => n === name);
  return hit ? hit[0] : null;
}

export type Detector = "scalar" | "graph" | "enrichment";
export const DETECTORS: readonly Detector[] = ["scalar", "graph", "enrichment"];

/** How much each kind says about buying intent, before age. */
export const KIND_WEIGHT: Record<SignalKind, number> = {
  REPLY: 90,
  MEETING: 85,
  JOB_CHANGE: 80,
  FUNDING: 75,
  INTENT: 65,
  HIRING: 60,
  TECH_STACK: 40,
};

/** A signal loses half its weight every 30 days. */
export const HALF_LIFE_DAYS = 30;
/** Nothing older than this is attached: it is history, not a signal. */
export const MAX_AGE_DAYS = 180;

const DAY_MS = 24 * 60 * 60 * 1000;

/** 1-100: the kind's weight halved every HALF_LIFE_DAYS since it was observed. A future date counts as now. */
export function scoreSignal(kind: SignalKind, observedAt: Date, now: Date, replyIntent?: SignalCandidate["replyIntent"]): number {
  const ageDays = Math.max(0, (now.getTime() - observedAt.getTime()) / DAY_MS);
  const base = kind === "REPLY" && replyIntent === "neutral" ? 35 : KIND_WEIGHT[kind];
  const score = Math.round(base * 0.5 ** (ageDays / HALF_LIFE_DAYS));
  return Math.min(100, Math.max(1, score));
}

export function tooOld(observedAt: Date, now: Date): boolean {
  return now.getTime() - observedAt.getTime() > MAX_AGE_DAYS * DAY_MS;
}

// ── Matching ─────────────────────────────────────────────────────────────

/** Lowercase, accents and punctuation off, one space between words. */
export function normalizeName(s: string | null | undefined): string {
  return (s ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const COMPANY_SUFFIXES = new Set(["inc", "incorporated", "llc", "ltd", "limited", "corp", "corporation", "co", "company", "gmbh", "plc", "sa", "ag", "bv", "the"]);

/** A company name without its legal suffix and a leading "the": "The Acme Co., Inc." reads "acme". */
export function normalizeCompany(s: string | null | undefined): string {
  return normalizeName(s)
    .split(" ")
    .filter((w) => w && !COMPANY_SUFFIXES.has(w))
    .join(" ");
}

/** A bare host: no scheme, path or www. Null when it is not a dotted host. */
export function normalizeDomain(s: string | null | undefined): string | null {
  const raw = (s ?? "").trim().toLowerCase();
  if (!raw) return null;
  let host = raw;
  try {
    host = new URL(raw.includes("://") ? raw : `https://${raw}`).hostname;
  } catch {
    return null;
  }
  host = host.replace(/^www\./, "").replace(/\.$/, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
}

/** Two people's names match: every word, in order, after normalizing. A first name alone never matches a full name. */
export function sameName(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = normalizeName(a);
  const y = normalizeName(b);
  return x.length > 0 && x === y && x.includes(" ");
}

/** Two company names match after their legal suffixes are dropped. */
export function sameCompany(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = normalizeCompany(a);
  return x.length > 0 && x === normalizeCompany(b);
}

export function sameDomain(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = normalizeDomain(a);
  return x !== null && x === normalizeDomain(b);
}

// ── What a detector proposes, and what is attached ───────────────────────

/** The record a signal is about. */
export type SignalTarget =
  | { type: "contact"; id: string; name: string | null; email: string | null; company: string | null; entityId: string | null; companyDomain: string | null }
  | { type: "company"; id: string; name: string; domain: string | null };

export interface SignalCandidate {
  kind: SignalKind;
  title: string;
  /** An Admetos URN or an https URL. */
  source: string;
  detector: Detector;
  observedAt: Date;
  /** What makes it unique for this record: a message id, a Graph URN, a funding round. */
  ref: string;
  replyIntent?: "buying" | "neutral";
}

export const URN = /^urn:admetos:[a-z][a-z0-9-]*[a-z0-9]:[a-z][a-z0-9_]{0,39}:[A-Za-z0-9._~-]{1,128}$/;

/** A source a person can follow: an Admetos URN or an https URL. */
export function validSource(s: string): boolean {
  if (s.length > 2000) return false;
  if (URN.test(s)) return true;
  try {
    return new URL(s).protocol === "https:";
  } catch {
    return false;
  }
}

export function dedupeKey(target: SignalTarget, c: Pick<SignalCandidate, "detector" | "kind" | "ref">): string {
  return `${target.type}:${target.id}:${c.detector}:${c.kind}:${c.ref}`.slice(0, 500);
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * The candidates worth attaching, each once: a valid source, a title, a real
 * date no older than MAX_AGE_DAYS, and not already attached (`known` holds the
 * dedupe keys the record already has). Detectors have already applied the
 * accuracy rule; this only refuses what is malformed or stale.
 */
export function admit(
  target: SignalTarget,
  candidates: readonly SignalCandidate[],
  known: ReadonlySet<string>,
  now: Date,
): (SignalCandidate & { dedupeKey: string; score: number })[] {
  const out: (SignalCandidate & { dedupeKey: string; score: number })[] = [];
  const seen = new Set(known);
  for (const c of candidates) {
    if (!SIGNAL_KINDS.includes(c.kind) || !DETECTORS.includes(c.detector)) continue;
    if (!validSource(c.source) || !c.title.trim() || !c.ref) continue;
    if (!(c.observedAt instanceof Date) || Number.isNaN(c.observedAt.getTime()) || tooOld(c.observedAt, now)) continue;
    const key = dedupeKey(target, c);
    if (seen.has(key)) continue;
    seen.add(key);
    const observedAt = c.observedAt.getTime() > now.getTime() ? now : c.observedAt;
    out.push({ ...c, title: clip(c.title.trim(), 200), observedAt, dedupeKey: key, score: scoreSignal(c.kind, observedAt, now, c.replyIntent) });
  }
  return out;
}
