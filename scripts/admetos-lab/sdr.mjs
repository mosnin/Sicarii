import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";

export async function sdrJourney({ app, crmHeaders, tool, seller, log }) {
  const config = {
    name: "Account research",
    state: "DRAFT",
    reviewRequired: true,
    knowledgeRevision: 0,
    sourceIds: [],
    mailboxIds: [],
    timezone: "America/New_York",
    startHour: 9,
    endHour: 17,
    sendDays: [1, 2, 3, 4, 5],
    dailySendLimit: 3,
    dailyDiscoveryLimit: 1,
    domain: "acme.test",
    industry: "",
    country: "",
    accounts: 1,
    title: "",
    people: 0,
    enrich: false,
    cadence: "once",
    runs: 1,
    maxCallMicros: 1000,
    maxRunMicros: 1000,
  };
  const submit = async (method, body) => {
    const res = await app.call("/api/ai-sdr", { method, headers: crmHeaders, body: JSON.stringify(body) });
    assert.equal(res.status, 200);
    assert.ok(res.headers.get("cache-control").includes("no-store"));
    return res.json();
  };
  const receipt = await submit("POST", { action: "create", key: randomUUID(), config });
  const row = (await tool("sales_sdr", { id: receipt.id })).items[0];
  assert.equal(row.lifetimeMicros, 1000);
  assert.equal(row.canPropose, true);
  assert.equal(row.reviewRequired, true);
  assert.equal(row.room, 0);
  const ref = { id: row.id, revision: row.revision };
  const budget = await tool("sales_sdr_capacity", { setups: [ref] });
  assert.equal(budget.gap, 3);
  const brief = await tool("sales_knowledge", { expectedRevision: 0 });
  assert.deepEqual(brief.reviewed, []);
  const result = await tool("sales_check_claims", {
    expectedRevision: 0,
    claims: [{ sourceId: randomUUID(), statement: "Missing claim." }],
  });
  assert.equal(result.exact, false);
  const input = { ...ref, key: randomUUID() };
  const proposal = await tool("sales_propose_sdr", input);
  assert.equal(proposal.replayed, false);
  assert.equal((await tool("sales_propose_sdr", input)).replayed, true);
  const plan = (await seller.get("/api/sales?view=research_plans&id=" + proposal.planId)).items[0];
  assert.equal(plan.setup.id, row.id);
  assert.equal(plan.status, "draft");
  assert.equal(plan.spentMicros, 0);
  assert.equal(
    (await seller.post("close_research_plan", { id: plan.id, revision: plan.revision })).status,
    200,
  );
  await submit("PATCH", { id: row.id, revision: proposal.revision, key: randomUUID(), action: "archive" });
  log("sales-development", {
    tools: 5,
    review: true,
    proposals: 1,
    replay: true,
    spent: 0,
    missingClaim: false,
  });
}
