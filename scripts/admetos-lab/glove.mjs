// Optional two-way check. Run only from the isolated Postgres tests.
// Use Glove's own disposable Convex, signed webhook and local MCP adapter.
import { mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { once } from "node:events";

if (!process.send || process.env.SCALAR_GLOVE_FIXTURE !== "1")
  throw new Error("Expected the local test runner.");
globalThis.fetch = async () => {
  throw new Error("Network access disabled for the interoperability fixture.");
};
const load = (file) => import(pathToFileURL(join(process.cwd(), file)).href);
const { scalarLab } = await load("scripts/tests/scalar-fixture.ts");
const { api } = await load("convex/_generated/api.ts");
mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-12-22T16:30:00.000Z") });
try {
  const { client, leadId, now, outbound, send, orgId, issuer, tool, productId, flowId } = await scalarLab();
  const result = await client.mutation(api.scalar.share, {
    leadId,
    version: now,
    key: randomUUID(),
    verified: true,
  });
  const lead = await outbound(result.id);
  assert(lead && !JSON.stringify(lead).includes("private discussion"));
  const response = once(process, "message");
  process.send({ orgId, issuer, lead });
  const [contact] = await response;
  assert.equal((await send(contact)).outcome, "applied");
  assert.equal((await send(contact)).outcome, "duplicate");
  const { items } = (await tool("list_scalar_contacts")).content;
  assert.equal(items.length, 1);
  const record = items[0];
  const proposal = {
    scalarContactId: record.id,
    scalarVersion: record.version,
    productId,
    flowId,
    meetingTitle: "Private title",
    scheduledStartAt: now + 3600000,
    timezone: "UTC",
    prospectName: "Zoë Law",
    prospectEmail: "zoe@company.test",
    prospectCompany: "Monument Ltd",
  };
  const key = randomUUID();
  const { content } = await tool("create_demo_meeting", proposal, key);
  assert.equal((await tool("create_demo_meeting", proposal, key)).idempotentReuse, true);
  const meetingCode = content.meetingCode;
  async function snapshot(name) {
    const transfers = await client.query(api.scalar.transfers, {});
    const row = transfers.items.find((v) => v.activity === name);
    assert(row, "No transfer for " + name);
    const body = await outbound(row.id);
    assert(body, "Missing event for " + name);
    assert(!JSON.stringify(body).includes("Private title"));
    assert(!JSON.stringify(body).includes("@company.test"));
    return body;
  }
  const scheduled = await snapshot("scheduled");
  await tool(
    "reschedule_demo_meeting",
    { meetingCode, newScheduledStartAt: now + 7200000, notifyInvitees: false },
    randomUUID(),
  );
  const rescheduled = await snapshot("rescheduled");
  await tool("cancel_demo_meeting", { meetingCode, notifyInvitees: false }, randomUUID());
  const canceled = await snapshot("canceled");
  process.send({ scheduled, rescheduled, canceled });
} finally {
  mock.timers.reset();
  if (process.connected) process.disconnect();
}
