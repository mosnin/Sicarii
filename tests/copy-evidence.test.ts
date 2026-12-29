import { it, describe, expect } from "vitest";
import { assessCopy, indicator, prepareCopy, statements, type Quote } from "@/lib/outreach/copy-evidence";

const phrase = "We reduced the pilot's wait time by 28%.";
const quote = { id: "first", url: "https://case.example/pilot", expiresAt: "2030-05-11T09:00:00.000Z" };
const sources = new Map<string, Quote | null>([[phrase, quote]]);
const check = (body: string, subject = "Next steps", db = sources) =>
  assessCopy(prepareCopy({ subject, body }), db);
describe("statement coverage", () => {
  it("locates exact sentences in original UTF-16 offsets and keeps personal copy out of the report", () => {
    const body = "Hi Jo,\r\n\r\nA small example.  " + phrase + "  Could you take a look?\nKim";
    const report = check(body);
    const start = body.indexOf(phrase);
    expect(report).toEqual({
      state: "matched",
      findings: [{ field: "body", start, end: start + phrase.length, quote }],
    });
    expect(JSON.stringify(report)).not.toContain("Hi Jo");
    expect(JSON.stringify(report)).not.toContain("28%");
  });
  it("matches a complete multi-sentence source as a single unit", () => {
    const statement = phrase + " Results vary.";
    expect(check(statement, "Pilot", new Map([[statement, quote]]))).toMatchObject({
      state: "matched",
      findings: [{ start: 0, end: statement.length, quote }],
    });
    expect(check("Results vary. " + phrase)).toMatchObject({ state: "matched" });
  });
  it("keeps quoted and unquoted statements separate in the same paragraph", () => {
    const mixed = check(phrase + " We guaranteed 40% improvement.", "$999 setup");
    expect(mixed).toMatchObject({
      state: "needs_proof",
      findings: [
        { field: "subject", issue: "measurement" },
        { field: "body", quote },
        { field: "body", issue: "promise" },
      ],
    });
  });
  it("refuses a substring, punctuation change, inflated result or lookalike typography", () => {
    for (const value of [
      "Source: " + phrase,
      phrase.slice(0, -1),
      phrase.replace("28", "82"),
      phrase.replace("28%", "２８％"),
      phrase.replace("28%", "28\u200b%"),
      phrase + " Today we are #1.",
    ]) {
      expect(check(value).state, value).toBe("needs_proof");
    }
  });
  it("keeps targeting notes, names and a request for a short call unverified", () => {
    expect(check("Can we talk for 15 minutes on June 8?", "Q3 rollout")).toEqual({
      state: "unflagged",
      findings: [],
    });
    const statement = "We handle scheduling.";
    expect(check(statement, "Hello", new Map([[statement, null]]))).toMatchObject({
      state: "needs_proof",
      findings: [{ issue: "unavailable" }],
    });
  });
  it("screens specific commercial language, including in a subject", () => {
    for (const [input, reason] of [
      ["Our customers include Blue Bank", "reference"],
      ["Trusted by your peers", "reference"],
      ["Our users cut costs in half.", "result"],
      ["Guaranteed approval.", "promise"],
      ["Best-in-class service", "comparison"],
      ["SOC 2 certified", "comparison"],
      ["Grew by 8x", "measurement"],
      ["2.5 percent", "measurement"],
      ["£200 per seat", "measurement"],
      ["1,500 customers", "measurement"],
      ["Revenue rose ８％", "measurement"],
    ])
      expect(indicator(input), input).toBe(reason);
  });
  it("retains a bounded set of complete candidates and refuses hidden direction changes", () => {
    const prepared = prepareCopy({ subject: "Hello", body: phrase + "\n" + phrase + "\nA".padEnd(705, "b") });
    expect(statements(prepared)).toEqual([phrase]);
    for (const text of ["Too long".repeat(2100), "One. ".repeat(49), "msg\u202areverse", "x\u0000y"])
      expect(check(text).state).toBe("needs_proof");
    expect(check("1".repeat(16000) + "%").state).toBe("needs_proof");
  });
});
