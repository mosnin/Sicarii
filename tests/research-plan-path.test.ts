import { describe, it, expect } from "vitest";
import { validate, bounds, type Spec } from "@/lib/sales/plans/spec";
import { path, type Evidence } from "@/lib/sales/plans/path";

const sample: Spec = {
  name: "Precision tools",
  industry: "Robotics",
  country: "US",
  accounts: 3,
  title: "Director",
  people: 2,
  enrich: true,
  cadence: "daily",
  runs: 4,
  maxCallMicros: 1000,
  maxRunMicros: 10000,
};
const account = (n: number) => ({
  name: "Company " + n,
  domain: "company" + n + ".example",
  industry: "Robotics",
  country: "US",
});
const person = (n: number, j = 0) => ({
  name: ["Avery", "Jordan", "Kris", "Lou", "Taylor"][j] + " Bennett",
  title: "Director",
  domain: account(n).domain,
  email: "user" + j + "@" + account(n).domain,
});
const rows = <T>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i));

describe("Treg plan limits", () => {
  it("uses integer micro-USD and bounded schedules", () => {
    expect(bounds(validate(sample))).toEqual({ steps: 13, maxMicros: 10000, lifetimeMicros: 40000 });
    expect(
      bounds(
        validate({
          ...sample,
          domain: "firm.test",
          country: undefined,
          industry: undefined,
          accounts: 1,
          people: 0,
          enrich: false,
          title: undefined,
        }),
      ),
    ).toEqual({ steps: 1, maxMicros: 1000, lifetimeMicros: 4000 });
    for (const bad of [
      { name: " " },
      { accounts: 11 },
      { domain: "firm.test" },
      { title: "" },
      { runs: 0 },
      { people: 0 },
      { industry: undefined },
      { maxCallMicros: 0 },
      { people: 1.2 },
      { cadence: "once" },
      { cadence: "weekly", runs: 15 },
      { maxRunMicros: 999 },
      { maxCallMicros: 250001 },
      { target: "external" },
      { approvedBy: "user" },
      { keyword: "query" },
      { title: "disguised\u202E text" },
    ])
      expect(() => validate({ ...sample, ...bad })).toThrow();
  });
  it("refuses an adjacent identity, inconsistent title and suppressed fields", () => {
    const e = new Map<string, Evidence>([["market", { companies: rows(3, account) }]]);
    e.set("company.0", { companies: [{ ...account(0), name: "Another company" }] });
    e.set("company.1", { companies: [account(1)] });
    e.set("company.2", { companies: [account(2)] });
    e.set("people.1", {
      people: [
        { ...person(1), title: "Other" },
        { ...person(1, 1), domain: "other.test" },
      ],
    });
    e.set("people.2", { people: [person(2), person(2, 1)] });
    const suppressed = new Set([person(2).email]);
    expect(path(sample, e, suppressed).action?.slot).toBe("profile.2.1");
    e.set("profile.2.1", { people: [{ ...person(2, 1), email: "unrelated@company2.example" }] });
    expect(path(sample, e, suppressed)).toEqual({ action: null, reviews: [], people: 0, companies: 2 });
    e.set("profile.2.1", { people: [person(2, 1)] });
    expect(path(sample, e, suppressed).reviews).toEqual([{ slot: "company.2", profiles: 1 }]);
    suppressed.add(account(2).domain);
    expect(path(sample, e, suppressed).reviews).toEqual([]);
  });
  it("selects the widest evidence first and never reuses a suppressed position", () => {
    const e = new Map<string, Evidence>([["market", { companies: rows(3, account) }]]);
    for (let i = 0; i < 3; i++) {
      e.set("company." + i, { companies: [account(i)] });
      e.set("people." + i, { people: rows(2, (j) => person(i, j)) });
    }
    const blocked = new Set<string>();
    expect(path(sample, e, blocked).action?.slot).toBe("profile.0.0");
    e.set("profile.0.0", { people: [person(0)] });
    expect(path(sample, e, blocked).action?.slot).toBe("profile.1.0");
    blocked.add(account(1).domain);
    expect(path(sample, e, blocked).action?.slot).toBe("profile.2.0");
    blocked.delete(account(1).domain);
    expect(path(sample, e, blocked).action?.slot).toBe("profile.1.0");
  });
});
