import { describe, expect, it, vi } from "vitest";
import { analyzeConversation } from "@/lib/signals/conversation";
import { pipelineForecast, planPipeline } from "@/lib/pipeline-forecast";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
const now = new Date("2026-12-16T12:00:00Z");
const date = (day: number) => new Date(+now + 86400000 * day);
const mail = (body: string, day: number) => ({ id: String(day), subject: "", body, sentAt: null, createdAt: date(day) });
const buyer = mail("Please send pricing", -4);
const review = { decision: "qualified", fit: true, evidence: "email:-4", qualifiedAt: date(-3), createdAt: date(-3), dueAt: date(1) };
const active = { id: "a", currency: "USD", amount: 12500, stage: "LEAD", closedAt: null,
  opportunityReviews: [review], analysis: analyzeConversation([buyer], [], now) };
const past = Array.from({length:20}, (_, i) => ({ ...active, id:String(i), stage:i < 8 ? "WON" : "LOST",
  closedAt:date(-50), opportunityReviews:[{ ...review, qualifiedAt:date(-60) }] }));
describe("pipeline outlook", () => {
  it("uses equivalent time at risk and separates money by currency", () => {
    const { queue, currencies } = planPipeline([active,{ ...active,id:"b",currency:"GBP" }],past,now);
    expect(queue[0].model).toEqual({ sample:20, won:8, probability:0.4 });
    expect(currencies.map(c => [c.currency,c.expected])).toEqual([["USD",5000],["GBP",5000]]);
  });
  it.each([-59,-57,-61])("excludes closures at or before the comparable age (%s)", day => {
    const { currencies } = planPipeline([active],[...past.slice(1),{...past[0],closedAt:date(day)}],now);
    expect(currencies[0].expected).toBeNull();
  });
  it("does not publish a partial sum for the currency", () => {
    const older = {...active,id:"z",opportunityReviews:[{...review,qualifiedAt:date(-12)}]};
    expect(planPipeline([active,older],past,now).currencies[0]).toMatchObject({ covered:1,deals:2,expected:null });
  });
  it("recalculates a reopened win and does not count late wins", () => {
    const updated = [...past.slice(2),{...past[0],stage:"OPEN",closedAt:null},{...past[1],closedAt:date(-29)}];
    expect(planPipeline([active],updated,now).queue[0].model?.won).toBe(6);
  });
  it("ranks overdue steps before new requests and holds stopped conversations", () => {
    const stale = { ...active, id:"stale", analysis:analyzeConversation([buyer,mail("We need proof",-1)],[],now) };
    const stop = { ...active, id:"stop", analysis:analyzeConversation([buyer,mail("Please remove me",-1)],[],now) };
    const overdue = { ...active, id:"due", opportunityReviews:[{...review,dueAt:now}] };
    const result = planPipeline([stop,active,stale,overdue],past,now);
    expect(result.queue.map(row => row.id)).toEqual(["due","stale","a","stop"]);
    expect(result.currencies[0].deals).toBe(1);
    expect(result.queue[3].reason).toBe("Opted out");
  });
  it.each([0,-1,null])("rejects missing or nonpositive amounts (%s)", amount => {
    expect(planPipeline([{...active,amount}],past,now).currencies).toEqual([]);
  });
  it("checks pipeline ownership before returning any details", async () => {
    const db = { $transaction: (run: (tx:object)=>unknown) => run({pipeline:{findFirst:vi.fn().mockResolvedValue(null)}}) };
    await expect(pipelineForecast("u","other",db as never)).rejects.toThrow("Pipeline not found");
  });
});
