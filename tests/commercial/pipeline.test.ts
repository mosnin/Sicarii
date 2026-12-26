import { describe, expect, it } from "vitest";
import { advanceStage, multiThreadRisk, STAGE_CRITERIA, stageExit, type DealEvidence } from "../../src/lib/commercial/pipeline";

const evidence = (over: Partial<DealEvidence> = {}): DealEvidence => ({
  meddpicc: {
    identify_pain: { value: "support backlog", evidence: 'caller said: "our support backlog is three days"' },
    metrics: { value: "40 tickets a day", evidence: 'caller said: "40 tickets a day"' },
    economic_buyer: { value: "the CFO signs off", evidence: 'caller said: "the CFO signs off"' },
    decision_criteria: { value: "must integrate with Zendesk", evidence: 'caller said: "must integrate with Zendesk"' },
    decision_process: { value: "pilot next quarter", evidence: 'caller said: "we pilot next quarter"' },
    champion: { value: "I'll champion this", evidence: 'caller said: "I\'ll champion this internally"' },
    ...(over.meddpicc ?? {}),
  },
  contactsEngaged: over.contactsEngaged ?? ["ada@buyer.test"],
  ...(over.nextStep !== undefined ? { nextStep: over.nextStep } : {}),
  ...(over.quoteUsd !== undefined ? { quoteUsd: over.quoteUsd } : {}),
  ...(over.paperProcessCleared !== undefined ? { paperProcessCleared: over.paperProcessCleared } : {}),
  ...(over.signedAt !== undefined ? { signedAt: over.signedAt } : {}),
  ...(over.onboardedAt !== undefined ? { onboardedAt: over.onboardedAt } : {}),
  ...(over.adoptionPct !== undefined ? { adoptionPct: over.adoptionPct } : {}),
  ...(over.expansionUsd !== undefined ? { expansionUsd: over.expansionUsd } : {}),
});

describe("pipeline stage exit criteria", () => {
  it("every stage after the entry point declares the evidence it needs", () => {
    expect(STAGE_CRITERIA.map((s) => s.stage)).toEqual(["discovery", "qualified", "proposal", "negotiation", "closed_won", "onboarding", "adopted", "expansion"]);
  });

  it("qualified needs pain, metrics, an economic buyer and a dated next step", () => {
    const without = stageExit("qualified", evidence());
    expect(without.passed).toBe(false);
    expect(without.missing).toContain("next_step");
    const withStep = stageExit("qualified", evidence({ nextStep: { text: "demo", at: "2026-12-22T15:00:00.000Z" } }));
    expect(withStep.passed).toBe(true);
    expect(withStep.met).toEqual(expect.arrayContaining(["identify_pain", "metrics", "economic_buyer", "next_step"]));
  });

  it("refuses a jump from discovery to negotiation and names what is missing", () => {
    const jump = advanceStage("discovery", "negotiation", evidence());
    expect(jump.stage).toBe("discovery");
    expect(jump.blocked).not.toEqual([]);
    const ok = advanceStage("discovery", "negotiation", evidence({ nextStep: { text: "demo", at: "2026-12-22T15:00:00.000Z" }, quoteUsd: 4800, paperProcessCleared: true }));
    expect(ok.stage).toBe("negotiation");
    expect(ok.blocked).toEqual([]);
  });

  it("runs the bowtie through expansion once the deal is won and adopted", () => {
    const won = evidence({ nextStep: { text: "kickoff", at: "2026-12-22T15:00:00.000Z" }, quoteUsd: 4800, paperProcessCleared: true, signedAt: "2026-12-20T00:00:00.000Z", onboardedAt: "2026-12-21T00:00:00.000Z", adoptionPct: 0.8, expansionUsd: 1200 });
    expect(advanceStage("negotiation", "expansion", won).stage).toBe("expansion");
    expect(advanceStage("negotiation", "expansion", { ...won, adoptionPct: 0.1 }).stage).toBe("onboarding");
  });

  it("flags a single-threaded deal above the ACV threshold with an ask for the economic buyer", () => {
    const risk = multiThreadRisk(evidence({ contactsEngaged: ["ada@buyer.test"] }), 40_000, { acvThresholdUsd: 25_000 });
    expect(risk.singleThreaded).toBe(true);
    expect(risk.flag).toBe(true);
    expect(risk.ask).toMatch(/economic buyer|champion/i);
    expect(multiThreadRisk(evidence({ contactsEngaged: ["a@b.test", "c@d.test"] }), 40_000, { acvThresholdUsd: 25_000 }).flag).toBe(false);
    expect(multiThreadRisk(evidence({ contactsEngaged: ["a@b.test"] }), 5_000, { acvThresholdUsd: 25_000 }).flag).toBe(false);
  });
});
