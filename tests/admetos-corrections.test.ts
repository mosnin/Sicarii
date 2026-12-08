/**
 * A person fixing a field an Admetos agent enriched is a correction (Admetos
 * ADR 0056), published once per record as claim.graded, refuted. The
 * conformance run checks the envelope with the kit's claim rules; this file
 * checks when one is published and when not.
 */
import { randomUUID } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { FakeDb } from "./admetos-fakes";

const live = vi.hoisted(() => ({ db: {} as object }));
vi.mock("@/lib/prisma", () => ({ prisma: new Proxy({}, { get: (_t, key) => Reflect.get(live.db, key) }) }));

import { actingAgent, correctedField, publishEnrichmentCorrection, withActingAgent } from "@/lib/admetos/corrections";
import { recordProvenance } from "@/lib/provenance";

const CFG = { eventsUrl: "https://events.test", issuer: "https://issuer.test", clientId: "scalar", clientSecret: "s" };
const DAY = 86_400_000;

function world() {
  const db = new FakeDb();
  const client = db.client();
  live.db = client;
  const workspaceId = randomUUID();
  const person = randomUUID();
  db.t.workspaces.push({ id: randomUUID(), issuer: CFG.issuer, orgId: "org_a", workspaceId });
  db.t.identities.push({ id: randomUUID(), issuer: CFG.issuer, subject: "usr_ada00001", userId: person, erasedAt: null });
  const contact = { id: randomUUID(), userId: workspaceId, name: "Bo", title: "VP Sales", phone: "+1 555", entityId: null, updatedAt: new Date() };
  db.t.contacts.push(contact);
  const correct = (after: Record<string, unknown>, at?: Date) =>
    publishEnrichmentCorrection(client, { recordType: "contact", recordId: contact.id, tenantId: workspaceId, personUserId: person, before: { ...contact }, after, at }, CFG);
  return { db, contact, correct };
}

describe("corrections of an agent's enrichment", () => {
  it("names only an Admetos agent's tool call as the actor", () => {
    expect(withActingAgent("admetos:agt_enricher01", actingAgent)).toBe("agt_enricher01");
    expect(withActingAgent("key_123", actingAgent)).toBeNull();
    expect(withActingAgent("admetos:usr_ada00001", actingAgent)).toBeNull();
    expect(actingAgent()).toBeNull();
  });

  it("publishes one refuted claim when a person changes what the agent wrote, and stamps the record", async () => {
    const { db, contact, correct } = world();
    await withActingAgent("admetos:agt_enricher01", () => recordProvenance({ recordType: "contact", recordId: contact.id, field: "title", source: "explorium", value: "VP Sales" }));
    expect(db.t.provenance[0]).toMatchObject({ agentId: "agt_enricher01" });
    expect(await correct({ title: "Head of Sales" })).toBe(true);
    expect(await correct({ title: "CRO" })).toBe(false);
    expect(db.t.outbox).toHaveLength(1);
    const e = db.t.outbox[0]!.envelope as { type: string; subject: string; data: { claim: { claimant: unknown; statement: string }; verdict: { outcome: string; grader: unknown } } };
    expect(e.type).toBe("com.admetos.scalar.claim.graded");
    expect(e.subject).toBe(`urn:admetos:scalar:claim:correction.override.contact.${contact.id}`);
    expect(e.data.claim.claimant).toEqual({ kind: "agent", id: "agt_enricher01" });
    expect(e.data.verdict).toMatchObject({ outcome: "refuted", grader: { kind: "person", id: "usr_ada00001" } });
    // Nothing typed leaves: neither value is in the event.
    expect(JSON.stringify(e)).not.toMatch(/VP Sales|Head of Sales/);
    expect(db.t.contacts[0]!.enrichmentCorrectedAt).toBeInstanceOf(Date);
  });

  it("publishes nothing for a value no agent wrote, or a field the person left alone", async () => {
    const { db, contact, correct } = world();
    await recordProvenance({ recordType: "contact", recordId: contact.id, field: "title", source: "explorium", value: "VP Sales" });
    await withActingAgent("admetos:agt_enricher01", () => recordProvenance({ recordType: "contact", recordId: contact.id, field: "phone", source: "pipe0", value: "+1 555" }));
    expect(await correct({ title: "Head of Sales" })).toBe(false);
    expect(await correct({ phone: "+1 555", name: "Bo Smith" })).toBe(false);
    expect(db.t.outbox).toHaveLength(0);
  });

  it("not once someone else changed the field, nor after the window", () => {
    const rows = [{ field: "title", agentId: "agt_enricher01", valueSnapshot: "VP Sales", retrievedAt: new Date(0) }];
    expect(correctedField(rows, { title: "VP Sales" }, { title: "CRO" }, new Date(DAY))).toEqual({ agentId: "agt_enricher01", workAt: new Date(0) });
    expect(correctedField(rows, { title: "Director" }, { title: "CRO" }, new Date(DAY))).toBeNull();
    expect(correctedField(rows, { title: "VP Sales" }, { title: "CRO" }, new Date(31 * DAY))).toBeNull();
  });

  it("publishes nothing when the bus is off", async () => {
    const { db, contact } = world();
    await withActingAgent("admetos:agt_enricher01", () => recordProvenance({ recordType: "contact", recordId: contact.id, field: "title", source: "explorium", value: "VP Sales" }));
    expect(await publishEnrichmentCorrection(db.client(), { recordType: "contact", recordId: contact.id, tenantId: contact.userId, personUserId: "x", before: contact, after: { title: "CRO" } }, null)).toBe(false);
  });
});
