import { writeFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import type { CampaignResponse, Prisma } from "@/generated/prisma/client";
import { applyInboundEvent } from "@/lib/admetos/intake";
import { reviewEnvelope } from "@/lib/admetos/attribution";
import { dealEnvelope, openDealEnvelope } from "@/lib/admetos/outbox";
import { SCALAR_EVENT_TYPES, type Envelope } from "@/lib/admetos/objects";
import { closedAtFor } from "@/lib/deal-updates";
import { FakeDb } from "./admetos-fakes";
import cases from "./fixtures/response.json";

const cfg = { issuer: "sample", eventsUrl: "https://events.test", clientId: "scalar", clientSecret: "example" };
afterEach(() => { vi.useRealTimers(); });

it.each(cases)("TellMe sharing $shareRespondent and attribution $grant remain independent", async ({ event, shareRespondent, grant }) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(event.time));
  const db = new FakeDb();
  db.t.workspaces.push({ workspaceId: "w1", issuer: cfg.issuer, orgId: event.orgid });
  const client = db.client();
  const result = await applyInboundEvent(client, cfg, event, "w1");
  expect(result.status).toBe(shareRespondent ? "created" : "ignored");
  expect((await applyInboundEvent(client, cfg, event, "w1")).status).toBe("duplicate");
  expect(db.t.campaignResponses).toHaveLength(shareRespondent && grant ? 1 : 0);
  const receipts = db.t.outbox.map(row => row.envelope as Envelope).filter(e => e.type === SCALAR_EVENT_TYPES["response.attributed"]);
  expect(receipts).toHaveLength(db.t.campaignResponses.length);
  if (!grant || !shareRespondent) return;
  const row = db.t.campaignResponses[0] as unknown as CampaignResponse;
  const at = new Date(Date.now() + 120000);
  receipts.push(reviewEnvelope(row, {
    id: "review1", entryId: "d1", actorId: "human", userId: "w1", contactId: row.contactId,
    createdAt: at, revision: 1, decision: "qualified", qualifiedAt: at, objection: null, fit: true,
    evidence: "email:private", nextStep: "private", dueAt: null, responseId: row.id,
  }));
  expect(JSON.stringify(receipts)).not.toMatch(/example.test|Sample Works|Test Buyer|private|human/);
  expect(receipts[1].data.contact).toEqual(receipts[0].data.contact);
  const get = (value: unknown) => ({ findUnique: async () => value });
  const contact = { id: row.contactId, name: "Sample Buyer", entityId: null };
  const entry = { id: "d1", userId: "w1", pipelineId: "p1", contactId: contact.id,
    stage: "REPLYING", amount: 1250000, currency: "USD", closedAt: null };
  const tx = { admetosWorkspace: get(db.t.workspaces[0]), contact: get(contact),
    pipeline: get({ name: "Example" }), pipelineEntry: get(entry) } as unknown as Prisma.TransactionClient;
  const deals: Envelope[] = [];
  for (const [stage, amount] of [["WON", 1250000], ["WON", 750000], ["ENGAGING", 750000], ["LOST", 750000]] as const) {
    const updatedAt = new Date(Date.UTC(2026, 11, 10 + deals.length, 10, 30));
    const before = { ...entry };
    Object.assign(entry, { stage, amount, updatedAt }, closedAtFor(before.stage, stage, updatedAt));
    deals.push((await dealEnvelope(tx, cfg, entry.id, before))!);
  }
  const events = [...deals, ...receipts];
  expect(events.map(e => e.type)).toEqual(["deal.won", "deal.corrected", "deal.reopened", "deal.lost",
    "response.attributed", "opportunity.reviewed"].map(n => "com.admetos.scalar." + n));
  expect(new Set(events.map(e => e.idempotencykey)).size).toBe(6);
  const graph = openDealEnvelope(event.orgid, {
    id: entry.id, contactId: contact.id, stage: "NEW", updatedAt: at,
  });
  expect(graph?.data.links).toEqual([{ rel: "about", urn: receipts[0].data.contact, is: "person" }]);
  expect(JSON.stringify(graph)).not.toMatch(/Sample Buyer|amount|currency|example.test/);
  if (process.env.SCALAR_CONTRACT_EXPORT) writeFileSync(process.env.SCALAR_CONTRACT_EXPORT, JSON.stringify({ deals, receipts, graph }));
});
