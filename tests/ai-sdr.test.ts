import { describe, it, expect } from "vitest";
import {
  aiSdrConfigSchema,
  aiSdrReadiness,
  defaultAiSdrConfig,
  deliveryWindow,
  researchTerms,
  type Conditions,
} from "@/lib/ai-sdr";
import { randomUUID } from "node:crypto";

const id = randomUUID();
const source = randomUUID();
const q = {
  ...defaultAiSdrConfig(),
  industry: "Robotics",
  country: "US",
  accounts: 2,
  people: 1,
  title: "Director",
  sourceIds: [source],
  mailboxIds: [id],
  knowledgeRevision: 1,
};
const env: Conditions = {
  knowledgeRevision: 1,
  currentSources: [source],
  hasBrief: true,
  senders: [{ id, email: "sender@example.test", cap: 10, room: 7, used: 3, issue: null }],
  paused: false,
  pending: false,
  hasFooter: true,
  workspaceRoom: 10,
  window: { sendWindowDays: [1, 2, 3, 4, 5], sendWindowStart: 8, sendWindowEnd: 17 },
  connected: true,
  agentAccess: true,
  allowance: 1000,
  checkedAt: "2026-12-29T16:00:00.000Z",
};
describe("AI SDR setup policy", () => {
  it("validates draft terms and never grants automatic activation", () => {
    expect(aiSdrConfigSchema.safeParse(defaultAiSdrConfig()).success).toBe(true);
    for (const patch of [
      { state: "ACTIVE" },
      { reviewRequired: false },
      { timezone: "not-a-zone" },
      { timezone: "+01:30" },
      { startHour: 17, endHour: 9 },
      { sendDays: [] },
      { sendDays: [1, 1] },
      { mailboxIds: [id, id] },
      { sourceIds: [source, source] },
      { dailySendLimit: 501 },
      { dailyDiscoveryLimit: -1 },
      { maxRunMicros: 999 },
      { runs: 31, cadence: "daily" },
      { cadence: "weekly", runs: 14 },
      { userId: "foreign" },
    ])
      expect(aiSdrConfigSchema.safeParse({ ...q, ...patch }).success, JSON.stringify(patch)).toBe(false);
    const ready = aiSdrReadiness(q, env);
    expect(ready.checks.every((check) => check.ok)).toBe(true);
    expect(ready).toMatchObject({
      ready: true,
      autonomousReady: false,
      canPropose: true,
      room: 5,
      records: 4,
      cost: { steps: 5, lifetimeMicros: 5000 },
    });
    expect(aiSdrReadiness(defaultAiSdrConfig(), env).canPropose).toBe(false);
  });
  it("uses the exact existing plan validator and has no sending terms in a Treg proposal", () => {
    expect(researchTerms(q)).toEqual({
      name: q.name,
      industry: "Robotics",
      country: "US",
      accounts: 2,
      people: 1,
      title: "Director",
      enrich: false,
      cadence: "once",
      runs: 1,
      maxCallMicros: 1000,
      maxRunMicros: 5000,
    });
    expect(() => researchTerms({ ...q, domain: "example.test" })).toThrow();
    expect(aiSdrReadiness({ ...q, dailyDiscoveryLimit: 3 }, env).canPropose).toBe(false);
    expect(aiSdrReadiness(q, { ...env, currentSources: [] }).canPropose).toBe(false);
    expect(aiSdrReadiness(q, { ...env, knowledgeRevision: 2 }).canPropose).toBe(false);
  });
  it("models only the intersection with workspace hours, including daylight changes", () => {
    expect(
      deliveryWindow(
        { ...q, sendDays: [0], startHour: 2, endHour: 4 },
        { ...env.window, sendWindowDays: [0], sendWindowStart: 2 },
        new Date("2026-03-08T06:00:00Z"),
      ).next,
    ).toBe("2026-03-08T07:00:00.000Z");
    expect(aiSdrReadiness({ ...q, sendDays: [0] }, env)).toMatchObject({ room: 0, window: { next: null } });
    expect(aiSdrReadiness(q, { ...env, pending: true }).room).toBe(0);
    expect(aiSdrReadiness(q, { ...env, paused: true }).room).toBe(0);
    expect(aiSdrReadiness(q, { ...env, hasFooter: false }).room).toBe(0);
  });
});
