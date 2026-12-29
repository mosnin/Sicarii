import { describe, it, expect, vi } from "vitest";
import { candidates, prospects } from "@/lib/sales/treg";
import { agentCatalog } from "@/lib/sales/research-agent";

const match = {
  full_name: "Alex Green",
  company_domain: "acme.test",
  title: "Engineer",
  work_email: "alex@acme.test",
};
const source = { mode: "source" as const, domain: "acme.test", maxCostMicros: 2000 };
const identity = { ...source, mode: "enrich" as const, fullName: "Alex Green" };
const receipt = { id: "rsr_0123456789", costMicros: 855 };
const tool = "treg.people.enrich";
const wrap = (output: unknown) => ({ receipt, result: { tool, output } });
const envelope = (output: unknown) =>
  wrap({
    output,
    raw: { people: [{ ...match, work_email: "decoy@acme.test" }] },
    _treg: { private: "never expose" },
  });
const entry = {
  id: tool,
  callable: true,
  kind: "routed",
  method: "POST",
  ownAccount: false,
  async: false,
  costMicros: 855,
};
describe("Treg through Admetos Research", () => {
  it("reads canonical routed searches and direct enrichment without provider extras", () => {
    const data = candidates(envelope({ ...match, phone: "ignored" }), identity);
    expect(data).toEqual({
      source: tool,
      receipt,
      saved: false,
      people: [{ name: "Alex Green", domain: "acme.test", email: "alex@acme.test", title: "Engineer" }],
    });
    for (const output of [{ people: [match] }, [match], { person: match }, match]) {
      expect(candidates(envelope(output), source)).toEqual(data);
      expect(candidates(wrap({ data: output }), source)).toEqual(data);
      expect(candidates(wrap(output), source)).toEqual(data);
    }
  });
  it("never scans raw provider data or partially reads an oversized response", () => {
    for (const output of [
      null,
      "unknown",
      { output: match },
      { people: null, ...match },
      { people: Array(1001).fill(match) },
      {},
    ]) {
      expect(candidates(envelope(output), identity).people).toEqual([]);
    }
    for (const v of [
      { raw: match, ...match },
      { _treg: {}, people: [match] },
      { output: null, data: match },
      { output: false, people: [match] },
    ])
      expect(candidates(wrap(v), identity).people).toEqual([]);
  });
  it("rejects contradictions, incomplete enrichment and misleading display strings", () => {
    for (const row of [
      { ...match, name: "Jules Green" },
      { ...match, company: { domain: "other.test" } },
      { ...match, company_domain: null },
      { ...match, full_name: "Alex Green" + " ".repeat(215) + "Jones" },
      { ...match, full_name: "Alex\u202e Green" },
      { ...match, full_name: "Alex\nGreen" },
      { ...match, company_domain: "ACME.TEST.MORE" },
    ])
      expect(candidates(envelope(row), identity).people).toEqual([]);
    expect(candidates(envelope(match), { ...identity, fullName: undefined }).people).toEqual([]);
    expect(
      candidates(envelope({ ...match, full_name: "René  Green" }), {
        ...identity,
        fullName: "Rene\u0301 green",
      }).people,
    ).toHaveLength(1);
    expect(candidates(envelope({ ...match, work_email: undefined }), identity).people[0]).not.toHaveProperty(
      "email",
    );
  });
  it("filters before clipping and checks conflicts beyond the requested page", () => {
    const other = { ...match, full_name: "June Doe", work_email: "june@acme.test" };
    const q = { ...source, limit: 1, fullName: "Alex Green" };
    expect(candidates(envelope({ people: [other, match] }), q).people[0].name).toBe("Alex Green");
    expect(
      candidates(envelope({ people: [other, match, { ...other, work_email: match.work_email }] }), q).people,
    ).toEqual([]);
  });
  it("prices the exact same search it seals, with a stable request key", async () => {
    const search = "treg.people.search";
    const catalogDescribe = vi.fn(async () => ({ ...entry, id: search, costMicros: 0 }));
    const catalogCall = vi.fn(async () => ({
      ...envelope({ people: [match] }),
      result: { ...envelope({ people: [match] }).result, tool: search },
    }));
    const result = await prospects(
      "test",
      { ...source, title: "Engineer", fullName: "Alex Green", limit: 3, requestKey: "abc" },
      { catalogDescribe, catalogCall },
    );
    expect(result.people).toHaveLength(1);
    expect(catalogCall).toHaveBeenCalledWith("test", {
      tool: search,
      arguments: { company_domain: source.domain, title: "Engineer", full_name: "Alex Green", limit: 3 },
      requestKey: "abc",
      maxCostMicros: 2000,
    });
  });
  it("does not call an unpriced, unrecognized or asynchronous endpoint", async () => {
    const catalogCall = vi.fn();
    for (const change of [
      { costMicros: null },
      { costMicros: NaN },
      { costMicros: -2 },
      { costMicros: 0.25 },
      { costMicros: 2001 },
      { id: "other" },
      { async: true },
      { ownAccount: true },
      { kind: "action" },
      { callable: false },
      { method: "GET" },
    ])
      await expect(
        prospects("w", identity, { catalogCall, catalogDescribe: async () => ({ ...entry, ...change }) }),
      ).rejects.toMatchObject({ status: 409 });
    await expect(
      prospects("w", { ...identity, fullName: "A -" }, { catalogCall, catalogDescribe: async () => entry }),
    ).rejects.toThrow("full name");
    expect(catalogCall).not.toHaveBeenCalled();
  });
  it("never exposes results with a malformed cost or different tool", async () => {
    for (const bad of [
      { id: "", costMicros: 0 },
      { ...receipt, costMicros: 855.5 },
      { ...receipt, costMicros: NaN },
      { ...receipt, costMicros: 2001 },
    ]) {
      await expect(
        prospects("w", identity, {
          catalogDescribe: async () => entry,
          catalogCall: async () => ({ ...envelope(match), receipt: bad }),
        }),
      ).rejects.toMatchObject({ status: 502 });
    }
    await expect(
      prospects("w", identity, {
        catalogDescribe: async () => entry,
        catalogCall: async () => ({ receipt, result: { tool: "other", output: match } }),
      }),
    ).rejects.toMatchObject({ status: 502 });
  });
  it("keeps generic catalog calls from returning unverified people or dropping filters", async () => {
    for (const args of [
      { full_name: "Alex Green" },
      { domain: "acme.test", full_name: "Alex Green", unverified: true },
    ]) {
      await expect(agentCatalog("x", { tool, arguments: args, maxCostMicros: 1000 })).rejects.toThrow(
        /sales_prospects/,
      );
    }
  });
});
