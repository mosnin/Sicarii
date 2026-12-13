/**
 * Signals: the accuracy rule, scoring, the three detectors against fakes of
 * their ports, and detectSignals end to end on the in-memory database with
 * the bus on, so a new signal lands in the outbox as a valid signal.detected.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { PrismaClient } from "@/generated/prisma/client";
import { admit, normalizeCompany, normalizeDomain, sameCompany, sameName, scoreSignal, validSource, type SignalTarget } from "@/lib/signals/core";
import {
  detectFromEnrichment,
  detectFromGraph,
  detectFromScalar,
  type EnrichmentSource,
  type GraphNode,
  type GraphReader,
  type Neighbourhood,
} from "@/lib/signals/detectors";
import { GraphUnavailable } from "@/lib/signals/adapters";
import { detectSignals, listSignals } from "@/lib/signals/operations";

import { FakeDb } from "./admetos-fakes";
import { objectEventProblems } from "./support/admetos-conformance/index.js";

const NOW = new Date("2026-12-13T12:00:00Z");
const days = (n: number) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);

const ada: Extract<SignalTarget, { type: "contact" }> = {
  type: "contact",
  id: "c1",
  name: "Ada Lovelace",
  email: "ada@acme.example",
  company: "Acme Inc.",
  entityId: null,
  companyDomain: null,
};
const acme: Extract<SignalTarget, { type: "company" }> = { type: "company", id: "e1", name: "Acme, Inc.", domain: "acme.example" };

describe("the accuracy rule's matching", () => {
  it("matches a full name exactly, never a first name alone or a different person", () => {
    expect(sameName("Ada Lovelace", "ada  lovelace")).toBe(true);
    expect(sameName("Adá Lovelace", "Ada Lovelace")).toBe(true);
    expect(sameName("Ada", "Ada")).toBe(false);
    expect(sameName("Ada Lovelace", "Ada Byron")).toBe(false);
    expect(sameName(null, "Ada Lovelace")).toBe(false);
  });

  it("matches companies past their legal suffix, and nothing else", () => {
    expect(normalizeCompany("The Acme Co., Inc.")).toBe("acme");
    expect(sameCompany("Acme Inc.", "ACME LLC")).toBe(true);
    expect(sameCompany("Acme Labs", "Acme")).toBe(false);
    expect(sameCompany("", "")).toBe(false);
  });

  it("reads a domain from a URL and refuses what is not a host", () => {
    expect(normalizeDomain("https://www.Acme.example/about")).toBe("acme.example");
    expect(normalizeDomain("acme")).toBeNull();
    expect(normalizeDomain(null)).toBeNull();
  });
});

describe("scoring and admission", () => {
  it("weighs a kind and halves it every 30 days, within 1-100", () => {
    expect(scoreSignal("REPLY", NOW, NOW)).toBe(90);
    expect(scoreSignal("REPLY", days(30), NOW)).toBe(45);
    expect(scoreSignal("TECH_STACK", days(179), NOW)).toBe(1);
    expect(scoreSignal("FUNDING", new Date(NOW.getTime() + 86_400_000), NOW)).toBe(75);
  });

  it("refuses a bad source, a stale date and a repeat, and keeps one of two identical candidates", () => {
    const base = { kind: "REPLY" as const, title: "Replied by email", detector: "scalar" as const, observedAt: days(1), ref: "email:1" };
    const ok = { ...base, source: "urn:admetos:scalar:conversation:c1" };
    expect(validSource("http://insecure.example")).toBe(false);
    expect(validSource("javascript:alert(1)")).toBe(false);
    const out = admit(ada, [ok, ok, { ...ok, ref: "email:2", source: "http://insecure.example" }, { ...ok, ref: "email:3", observedAt: days(200) }], new Set(), NOW);
    expect(out.map((c) => c.ref)).toEqual(["email:1"]);
    expect(admit(ada, [ok], new Set([out[0]!.dedupeKey]), NOW)).toEqual([]);
  });
});

describe("the Scalar detector", () => {
  it("reads inbound messages, completed calls and deals being worked; never outbound or short calls", () => {
    const out = detectFromScalar(ada, {
      emails: [
        { id: "m1", direction: "INBOUND", sentAt: days(2), createdAt: days(2) },
        { id: "m2", direction: "OUTBOUND", sentAt: days(3), createdAt: days(3) },
      ],
      social: [{ id: "s1", channel: "LINKEDIN", direction: "INBOUND", sentAt: null, createdAt: days(4) }],
      calls: [
        { id: "k1", status: "completed", durationSec: 600, startedAt: days(5), createdAt: days(5) },
        { id: "k2", status: "completed", durationSec: 20, startedAt: days(5), createdAt: days(5) },
        { id: "k3", status: "failed", durationSec: 600, startedAt: days(5), createdAt: days(5) },
      ],
      deals: [
        { id: "d1", stage: "REPLYING", lastActivityAt: days(1), pipelineName: "Q1 outbound" },
        { id: "d2", stage: "NEW", lastActivityAt: days(1), pipelineName: "Q1 outbound" },
      ],
    });
    expect(out.map((c) => [c.kind, c.title, c.ref])).toEqual([
      ["REPLY", "Replied by email", "email:m1"],
      ["REPLY", "Replied on LinkedIn", "social:s1"],
      ["MEETING", "Spoke on a call", "call:k1"],
      ["INTENT", "Engaged in Q1 outbound", `deal:d1:${days(1).toISOString().slice(0, 10)}`],
    ]);
    expect(out.every((c) => c.detector === "scalar")).toBe(true);
    expect(detectFromScalar(acme, { emails: [], social: [], calls: [], deals: [] })).toEqual([]);
  });
});

/** A fake Graph holding nodes by URN, with neighbours by URN. */
function fakeGraph(opts: { nodes?: Record<string, GraphNode>; neighbours?: Record<string, GraphNode[]> }): GraphReader & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async node(urn) {
      asked.push(`node ${urn}`);
      return opts.nodes?.[urn] ?? null;
    },
    async neighbours(urn): Promise<Neighbourhood> {
      asked.push(`neighbours ${urn}`);
      return { root: urn, nodes: (opts.neighbours?.[urn] ?? []).map((n) => ({ ...n, depth: 1 })), truncated: false };
    },
  };
}

const rec = (urn: string, card: GraphNode["records"][number]["card"], time = days(3).toISOString()) => ({
  urn,
  app: urn.split(":")[2]!,
  kind: urn.split(":")[3]!,
  card,
  time,
});
const node = (urn: string, card: GraphNode["records"][number]["card"], time?: string): GraphNode => ({ id: urn, urns: [urn], card, records: [rec(urn, card, time)] });

describe("the Graph detector", () => {
  const own = "urn:admetos:scalar:contact:c1";

  it("finds a job change only on a record joined by same_as with the same name", async () => {
    const podiumAda = rec("urn:admetos:podium:member:p1", { is: "person", title: "Ada Lovelace", org: "Globex" });
    const podiumOther = rec("urn:admetos:podium:member:p2", { is: "person", title: "Grace Hopper", org: "Navy" });
    const graph = fakeGraph({
      nodes: { [own]: { id: own, urns: [own, podiumAda.urn, podiumOther.urn], records: [rec(own, { is: "person", title: "Ada Lovelace", org: "Acme Inc." }), podiumAda, podiumOther] } },
    });
    const out = await detectFromGraph(ada, graph);
    expect(out.map((c) => [c.kind, c.title, c.source])).toEqual([["JOB_CHANGE", "Now at Globex", podiumAda.urn]]);
  });

  it("counts only the newest outside record of where they work, so an older employer is not a job change", async () => {
    const older = rec("urn:admetos:podium:member:p1", { is: "person", title: "Ada Lovelace", org: "Globex" }, "2026-11-01T09:00:00Z");
    const newer = rec("urn:admetos:tellme:respondent:r2", { is: "person", title: "Ada Lovelace", org: "ACME LLC" }, "2026-12-13T09:00:00Z");
    const joined = (records: GraphNode["records"]) => fakeGraph({ nodes: { [own]: { id: own, urns: records.map((r) => r.urn), records } } });
    expect(await detectFromGraph(ada, joined([older, newer]))).toEqual([]);
    expect(await detectFromGraph(ada, joined([newer, older]))).toEqual([]);
    const moved = rec("urn:admetos:tellme:respondent:r3", { is: "person", title: "Ada Lovelace", org: "Initech" }, "2026-12-20T09:00:00Z");
    expect((await detectFromGraph(ada, joined([older, newer, moved]))).map((c) => [c.title, c.source])).toEqual([["Now at Initech", moved.urn]]);
  });

  it("reads meetings and intent from the record's own neighbourhood only, never a same-name record nobody joined", async () => {
    const meeting = node("urn:admetos:podium:meeting:m9", { is: "meeting", title: "Intro" });
    const response = node("urn:admetos:tellme:response:x2", { is: "document", title: "Response" });
    const stranger = node("urn:admetos:tellme:respondent:r1", { is: "person", title: "Ada Lovelace", org: "Initech" });
    const graph = fakeGraph({
      neighbours: { [own]: [meeting, response], [stranger.id]: [node("urn:admetos:tellme:response:x1", { is: "document", title: "Response" })] },
    });
    const out = await detectFromGraph(ada, graph);
    expect(out.map((c) => [c.kind, c.source])).toEqual([
      ["MEETING", "urn:admetos:podium:meeting:m9"],
      ["INTENT", "urn:admetos:tellme:response:x2"],
    ]);
    expect(graph.asked).toEqual([`node ${own}`, `neighbours ${own}`]);
  });

  it("reads a company by its own URN too", async () => {
    const company = "urn:admetos:scalar:company:e1";
    const graph = fakeGraph({ neighbours: { [company]: [node("urn:admetos:marketer:touch:t1", { is: "message", title: "Opened the launch email" })] } });
    expect((await detectFromGraph(acme, graph)).map((c) => [c.kind, c.source])).toEqual([["INTENT", "urn:admetos:marketer:touch:t1"]]);
    expect(graph.asked).toEqual([`node ${company}`, `neighbours ${company}`]);
  });

  it("lets a Graph outage through, so it is reported rather than read as nothing found", async () => {
    const down: GraphReader = {
      node: async () => {
        throw new GraphUnavailable("HTTP 503");
      },
      neighbours: async () => ({ root: "", nodes: [], truncated: false }),
    };
    await expect(detectFromGraph(ada, down)).rejects.toBeInstanceOf(GraphUnavailable);
  });
});

describe("the enrichment detector", () => {
  const source = (facts: Awaited<ReturnType<EnrichmentSource["facts"]>>): EnrichmentSource => ({ name: "fake", facts: async () => facts });

  it("attaches a fact only when the provider names the same company at the same domain", async () => {
    const out = await detectFromEnrichment(
      acme,
      source([
        { kind: "FUNDING", title: "Raised a Series B round", observedAt: days(10), ref: "b", subject: { name: "ACME Inc", domain: "www.acme.example" }, url: "https://news.example/acme-b" },
        { kind: "HIRING", title: "Hiring 12 engineers", observedAt: days(2), ref: "h", subject: { name: "Acme Labs", domain: "acme.example" } },
        { kind: "TECH_STACK", title: "Runs postgres", observedAt: days(1), ref: "t", subject: { name: "Acme", domain: "acme.other" } },
        { kind: "HIRING", title: "Hiring 3 sellers", observedAt: days(2), ref: "n", subject: { domain: "acme.example" } },
        { kind: "FUNDING", title: "Raised a seed round", observedAt: days(2), ref: "s", subject: { name: "Acme", domain: null } },
      ]),
    );
    expect(out.map((c) => [c.kind, c.source, c.ref])).toEqual([["FUNDING", "https://news.example/acme-b", "fake:b"]]);
  });

  it("asks nothing for a company with no domain, or for a contact", async () => {
    const facts = vi.fn(async () => []);
    await detectFromEnrichment({ ...acme, domain: null }, { name: "fake", facts });
    await detectFromEnrichment(ada, { name: "fake", facts });
    expect(facts).not.toHaveBeenCalled();
  });
});

describe("detectSignals end to end", () => {
  beforeAll(() => {
    vi.stubEnv("ADMETOS_ISSUER", "https://accounts.admetos.test");
    vi.stubEnv("ADMETOS_CLIENT_ID", "scalar");
    vi.stubEnv("ADMETOS_CLIENT_SECRET", "placeholder-secret");
    vi.stubEnv("ADMETOS_EVENTS_URL", "https://events.admetos.test");
  });
  afterAll(() => vi.unstubAllEnvs());

  const manifest = JSON.parse(readFileSync(path.join(__dirname, "../public/.well-known/admetos-app.json"), "utf8"));

  function setup() {
    const fake = new FakeDb();
    const empty = { findMany: async () => [] };
    const db = Object.assign(fake.client(), { contactEmail: empty, contactSocialMessage: empty, contactCall: empty }) as unknown as PrismaClient;
    const ws = randomUUID();
    const other = randomUUID();
    fake.t.workspaces.push({ id: randomUUID(), issuer: "https://accounts.admetos.test", orgId: "org_acme12345", workspaceId: ws });
    fake.t.entities.push({ id: "e1", userId: ws, name: "Acme, Inc.", domain: "acme.example" });
    fake.t.entities.push({ id: "e2", userId: other, name: "Acme, Inc.", domain: "acme.example" });
    return { fake, db, ws, other };
  }
  const credits = () => ({ ensure: vi.fn(async () => {}), spend: vi.fn(async () => {}) });
  const funding: EnrichmentSource = {
    name: "fake",
    facts: async () => [{ kind: "FUNDING", title: "Raised a Series B round", observedAt: days(10), ref: "b", subject: { name: "Acme", domain: "acme.example" } }],
  };

  it("attaches, publishes signal.detected through the outbox, charges once, and attaches nothing twice", async () => {
    const { fake, db, ws } = setup();
    const c = credits();
    const first = await detectSignals(ws, "urn:admetos:scalar:company:e1", { db, graph: null, enrichment: funding, credits: c, now: NOW });
    expect(first.attached.map((s) => [s.kind, s.title, s.detector, s.score])).toEqual([["funding", "Raised a Series B round", "enrichment", 60]]);
    expect(first.detectors).toEqual({ scalar: "not_applicable", graph: "off", enrichment: "ran" });
    expect(c.ensure).toHaveBeenCalledTimes(1);
    expect(c.spend).toHaveBeenCalledTimes(1);

    const events = fake.t.outbox.map((r) => r.envelope as Record<string, unknown>);
    expect(events.map((e) => e.type)).toEqual(["com.admetos.scalar.signal.detected"]);
    expect(events[0]!.subject).toBe("urn:admetos:scalar:company:e1");
    expect(objectEventProblems(manifest, events[0])).toEqual([]);
    expect((events[0]!.data as { signal: Record<string, unknown> }).signal).toMatchObject({ kind: "funding", score: 60, source: "urn:admetos:scalar:company:e1" });

    const again = await detectSignals(ws, "urn:admetos:scalar:company:e1", { db, graph: null, enrichment: funding, credits: c, now: NOW });
    expect(again.attached).toEqual([]);
    expect(c.spend).toHaveBeenCalledTimes(1);
    expect(fake.t.outbox).toHaveLength(1);
    expect((await listSignals(ws, { urn: "urn:admetos:scalar:company:e1" }, db)).signals).toHaveLength(1);
  });

  it("charges and reports only what it wrote when a racing detection attached the same signal first", async () => {
    const { fake, db, ws } = setup();
    await detectSignals(ws, "urn:admetos:scalar:company:e1", { db, graph: null, enrichment: funding, credits: credits(), now: NOW });
    // The racing call checked for known signals before the first one committed, so it saw none.
    const raced = new Proxy(db, {
      get(target, prop, recv) {
        if (prop !== "signal") return Reflect.get(target, prop, recv);
        const signal = target.signal;
        return new Proxy(signal, {
          get(t, k, r) {
            if (k !== "findMany") return Reflect.get(t, k, r);
            return async (args: { where?: { dedupeKey?: unknown } }) => (args?.where?.dedupeKey ? [] : t.findMany(args as never));
          },
        });
      },
    }) as PrismaClient;
    const c = credits();
    const second = await detectSignals(ws, "urn:admetos:scalar:company:e1", { db: raced, graph: null, enrichment: funding, credits: c, now: NOW });
    expect(second.attached).toEqual([]);
    expect(c.spend).not.toHaveBeenCalled();
    expect(fake.t.outbox).toHaveLength(1);
    expect(fake.t.signals).toHaveLength(1);
  });

  it("never reads or writes another tenant's company, and says when the Graph is down", async () => {
    const { db, ws, other } = setup();
    await expect(detectSignals(ws, "urn:admetos:scalar:company:e2", { db, graph: null, enrichment: funding, credits: credits(), now: NOW })).rejects.toThrow("Company not found");
    const down: GraphReader = {
      node: async () => {
        throw new GraphUnavailable("HTTP 503");
      },
      neighbours: async () => ({ root: "", nodes: [], truncated: false }),
    };
    const r = await detectSignals(other, "urn:admetos:scalar:company:e2", { db, graph: down, enrichment: null, now: NOW });
    expect(r.detectors.graph).toBe("unavailable");
    expect(r.notes.join(" ")).toContain("unavailable");
    await expect(listSignals(ws, { kind: "rumour" }, db)).rejects.toThrow("kind must be one of");
  });

  it("refuses a URN that is not a Scalar contact or company", async () => {
    const { db, ws } = setup();
    await expect(detectSignals(ws, "urn:admetos:podium:member:p1", { db, graph: null, enrichment: null, now: NOW })).rejects.toThrow("urn must name");
  });
});
