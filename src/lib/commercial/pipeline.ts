// Pipeline stages with exit criteria (docs/SALES.md §1; round-5 plan N2, N4). A deal's stage is not a label the model
// picks: each stage names the evidence that must exist before a deal leaves it, and `advanceStage` walks the sequence
// one stage at a time so a jump to negotiation without a quote simply does not happen. The sequence is a bowtie: the
// left side is the sale, and once a deal is won it keeps moving through onboarding, adoption and expansion, so revenue
// after the signature is the same pipeline rather than a different system.
import type { MeddpiccField } from "./scribe";

export const PIPELINE_STAGES = ["lead", "discovery", "qualified", "proposal", "negotiation", "closed_won", "onboarding", "adopted", "expansion", "closed_lost"] as const;
export type PipelineStage = (typeof PIPELINE_STAGES)[number];

/** The bowtie, in order. `closed_lost` is an exit, not a step, so it is not on the path. */
export const STAGE_SEQUENCE: PipelineStage[] = ["lead", "discovery", "qualified", "proposal", "negotiation", "closed_won", "onboarding", "adopted", "expansion"];

/** What a deal must carry for a stage to be true. Evidence fields are MEDDPICC slots; the rest are facts. */
export interface DealEvidence {
  /** MEDDPICC with the caller turn each value came from (the scribe refuses a value with no caller turn behind it). */
  meddpicc: Partial<Record<MeddpiccField, { value: string; evidence: string }>>;
  /** The agreed next step. A step without a date does not count: "I'll follow up" is not an advance. */
  nextStep?: { text: string; at?: string };
  /** An amount from the deal desk or an approved quote, never a number the model said. */
  quoteUsd?: number;
  paperProcessCleared?: boolean;
  signedAt?: string;
  onboardedAt?: string;
  /** Seats or usage live, 0..1. */
  adoptionPct?: number;
  expansionUsd?: number;
  /** Distinct people at the account this deal has actually spoken with. */
  contactsEngaged: string[];
}

export interface StageCriteria { stage: PipelineStage; requires: readonly string[]; why: string }

/**
 * What must be true for a deal to BE at a stage. `lead` is the entry point and needs nothing; every stage after it
 * names its own evidence. MEDDPICC letters are required where a seller would genuinely be unable to forecast without
 * them: pain and metrics to qualify, the economic buyer before a price, paper process before a signature.
 */
export const STAGE_CRITERIA: StageCriteria[] = [
  { stage: "discovery", requires: ["identify_pain"], why: "Discovery starts once the caller named a problem." },
  { stage: "qualified", requires: ["identify_pain", "metrics", "economic_buyer", "next_step"], why: "Qualified means a quantified pain, someone who signs, and a dated next step." },
  { stage: "proposal", requires: ["quote", "decision_criteria", "decision_process"], why: "A proposal needs a desk-backed amount and the buyer's criteria and process." },
  { stage: "negotiation", requires: ["quote", "paper_process"], why: "Negotiation needs procurement or legal in motion." },
  { stage: "closed_won", requires: ["signed"], why: "Won when the order form is signed." },
  { stage: "onboarding", requires: ["onboarded"], why: "Onboarding starts when the account is live." },
  { stage: "adopted", requires: ["adoption"], why: "Adopted at half of seats or usage live." },
  { stage: "expansion", requires: ["expansion"], why: "Expansion once there is more revenue on the same account." },
];

const MEDDPICC_REQUIREMENT = new Set<string>(["identify_pain", "metrics", "economic_buyer", "decision_criteria", "decision_process", "paper_process", "champion", "competition"]);

/** Whether one named requirement holds. */
function holds(key: string, ev: DealEvidence): boolean {
  // Paper process counts either way: the caller named procurement or legal, or the paperwork is confirmed in motion.
  if (key === "paper_process") return Boolean(ev.paperProcessCleared) || Boolean(ev.meddpicc.paper_process?.value.trim() && ev.meddpicc.paper_process.evidence.trim());
  if (MEDDPICC_REQUIREMENT.has(key)) {
    const fact = ev.meddpicc[key as MeddpiccField];
    return Boolean(fact?.value.trim() && fact.evidence.trim());
  }
  switch (key) {
    case "next_step": return Boolean(ev.nextStep?.text.trim() && ev.nextStep.at && Number.isFinite(Date.parse(ev.nextStep.at)));
    case "quote": return Number.isFinite(ev.quoteUsd) && (ev.quoteUsd ?? 0) > 0;
    case "signed": return Number.isFinite(Date.parse(ev.signedAt ?? ""));
    case "onboarded": return Number.isFinite(Date.parse(ev.onboardedAt ?? ""));
    case "adoption": return (ev.adoptionPct ?? 0) >= 0.5 && (ev.adoptionPct ?? 0) <= 1;
    case "expansion": return Number.isFinite(ev.expansionUsd) && (ev.expansionUsd ?? 0) > 0;
    default: return false;
  }
}

/** Whether a deal's evidence puts it at `stage`, and which of that stage's criteria are still missing. */
export function stageExit(stage: PipelineStage, ev: DealEvidence): { stage: PipelineStage; met: string[]; missing: string[]; passed: boolean; why: string } {
  const c = STAGE_CRITERIA.find((e) => e.stage === stage);
  if (!c) return { stage, met: [], missing: [], passed: true, why: "The entry point: a lead needs no evidence." };
  const met = c.requires.filter((r) => holds(r, ev));
  const missing = c.requires.filter((r) => !holds(r, ev));
  return { stage, met, missing, passed: missing.length === 0, why: c.why };
}

/**
 * Walk from `from` towards `to` one stage at a time, stopping below the first stage whose own criteria are not met.
 * A deal never skips a stage and never advances on an assertion: the answer is the furthest stage its evidence earns,
 * plus what blocked the next one.
 */
export function advanceStage(from: PipelineStage, to: PipelineStage, ev: DealEvidence): { stage: PipelineStage; blocked: string[]; blockedAt: PipelineStage | null } {
  if (to === "closed_lost") return { stage: "closed_lost", blocked: [], blockedAt: null };
  const start = STAGE_SEQUENCE.indexOf(from);
  const target = STAGE_SEQUENCE.indexOf(to);
  if (start < 0 || target < 0 || target <= start) return { stage: from, blocked: [], blockedAt: null };
  for (let at = start + 1; at <= target; at++) {
    const gate = stageExit(STAGE_SEQUENCE[at]!, ev);
    if (!gate.passed) return { stage: STAGE_SEQUENCE[at - 1]!, blocked: gate.missing, blockedAt: STAGE_SEQUENCE[at]! };
  }
  return { stage: STAGE_SEQUENCE[target]!, blocked: [], blockedAt: null };
}

/** The stage a deal has earned from its evidence alone, walking as far up the sequence as the criteria allow. */
export function earnedStage(ev: DealEvidence, from: PipelineStage = "lead"): PipelineStage {
  return advanceStage(from, "expansion", ev).stage;
}

export interface MultiThreadRisk { singleThreaded: boolean; flag: boolean; contacts: number; acvUsd: number; ask: string | null }

/**
 * A deal above the ACV threshold with one contact is the single biggest avoidable loss in a committee sale. The flag
 * carries the ask the agent should make on the next call, which the playbook speaks (WP10 persona 3).
 */
export function multiThreadRisk(ev: DealEvidence, acvUsd: number, opts: { acvThresholdUsd?: number; minContacts?: number } = {}): MultiThreadRisk {
  const minContacts = opts.minContacts ?? 2;
  const contacts = new Set(ev.contactsEngaged.map((c) => c.trim().toLowerCase()).filter(Boolean)).size;
  const singleThreaded = contacts < minContacts;
  const flag = singleThreaded && acvUsd >= (opts.acvThresholdUsd ?? 25_000);
  const who = ev.meddpicc.economic_buyer?.value ? "the economic buyer" : ev.meddpicc.champion?.value ? "the champion's colleagues" : "the economic buyer";
  return { singleThreaded, flag, contacts, acvUsd, ask: flag ? `Only ${contacts} person at this account has spoken with us on a $${Math.round(acvUsd).toLocaleString("en-US")} deal. Ask to bring in ${who}: "Who else would want a say before this goes ahead, and could we get fifteen minutes with them?"` : null };
}
