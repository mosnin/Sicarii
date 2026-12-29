import { expect, it } from "vitest";
import { reviewRecommendation } from "@/lib/commercial-reads";
import draft from "../docs/product/opportunity-resident.json";
import manifest from "../public/.well-known/admetos-app.json";

const request = { stage: "NEW", decision: null, blocked: false, incomplete: false,
  overdue: false, changed: false, buyerRequest: true };

it.each([
  [{}, "request_human_review"], [{ buyerRequest: false }, "wait"],
  [{ decision: "qualified" }, "wait"], [{ decision: "disqualified" }, "hold"],
  [{ overdue: true }, "review_due_step"], [{ changed: true, overdue: true }, "recheck_evidence"],
  [{ blocked: true, changed: true, overdue: true }, "hold"],
  [{ incomplete: true, overdue: true }, "hold"], [{ stage: "WON" }, "closed"], [{ stage: "LOST" }, "closed"],
] as const)("returns only an internal proposal for %j", (change, expected) => {
  expect(reviewRecommendation({ ...request, ...change })).toBe(expected);
});

it("limits the draft resident to the three declared reads and existing wakes", () => {
  expect(draft.autonomy).toBe("propose");
  expect(draft.tools).toEqual(["scalar_get_opportunity_review", "scalar_get_opportunity_committee", "scalar_pipeline_forecast"]);
  for (const tool of draft.tools) {
    expect(manifest.mcp.tools).toContainEqual({ name: tool.slice("scalar_".length), effect: "read" });
  }
  for (const wake of draft.wakes) {
    expect(manifest.events.publishes.some(e => e.type === wake.type)).toBe(true);
  }
});
