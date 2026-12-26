import { describe, expect, it } from "vitest";
import { analyzeConversation, HISTORY_LIMIT } from "@/lib/signals/conversation";
import { authoredText } from "@/lib/signals/reply";

const at = (n: number) => new Date(2026, 2, 1, 10, n);
const email = (body: string, n = 1, subject = "") =>
  ({ id: "id" + n, body, subject, createdAt: at(n), sentAt: null });
const analyze = (body: string) => analyzeConversation([email(body)], [], at(10));

describe("buyer language", () => {
  it.each([
    ["Please send pricing", "Commercial request", null],
    ["Book a demo", "Demo requested", null],
    ["Please send a contract", "Contract or purchase", null],
    ["Let's move forward", "Contract or purchase", null],
    ["We cannot afford the plan", "Concern raised", "price"],
    ["The quote is over our budget", "Concern raised", "price"],
    ["We need CFO approval", "Concern raised", "authority"],
    ["We need proof", "Concern raised", "trust"],
    ["We need a security review", "Concern raised", "trust"],
    ["We are missing the integration", "Concern raised", "product"],
    ["Let's revisit next month", "Concern raised", "timing"],
    ["No thanks", "Declined", null],
    ["Not ready to buy", "Declined", "timing"],
    ["Please remove me", "Opted out", null],
    ["Automatic reply", "No buyer evidence", null],
    ["Thanks", "Exploring", null],
    ["Pricing is not too expensive", "Exploring", null],
    ["It is no longer too costly", "Exploring", null],
    ["We don't need proof", "Exploring", null],
    ["Too expensive. We need board approval.", "Exploring", null],
  ])("grounds the suggestion in %s", (body, segment, objection) => {
    expect(analyze(body).summary).toMatchObject({ segment, objection });
  });
  it.each(["\n> ", "<br>&gt; ", "<blockquote>", "\nOn Tuesday Pat wrote:\n", "<div>From: sender</div>"])(
    "keeps quoted pitches out of excerpts %s", quote => {
      const body = "Thanks" + quote + "Please book a demo. Too expensive";
      expect(authoredText(body)).toBe("Thanks");
      expect(analyze(body).summary.segment).toBe("Exploring");
    });
  it("does not use an inherited subject as a purchase request", () => {
    const result = analyzeConversation([email("Thanks", 1, "Re: send a contract")], [], at(5));
    expect(result.summary.segment).toBe("Exploring");
  });
  it("does not treat template only content as evidence", () => {
    expect(analyze("<blockquote>Can you send pricing?</blockquote>").messages).toEqual([]);
  });
});

describe("cross channel evidence", () => {
  it("ignores an automatic reply after a buyer request", () => {
    const result = analyzeConversation([email("Out of office", 3)], [email("Book a demo", 2)], at(5));
    expect(result.summary).toMatchObject({ segment: "Demo requested", evidence: "social:id2", automated: 1, humanReplies: 1 });
    expect(result.messages[0].canQualify).toBe(false);
  });
  it.each([1, 2, 3])("respects an opt out across channels at %i", n => {
    const result = analyzeConversation([email("Send a quote", 2)], [email("Stop", n)], at(5));
    expect(result.summary).toMatchObject({ blocked: true, segment: "Opted out" });
    expect(result.messages.some(m => m.canQualify)).toBe(false);
  });
  it("requires fresh evidence after refusal", () => {
    const result = analyzeConversation([email("Please send pricing", 1), email("Send a contract", 3)],
      [email("Not interested", 2)], at(6));
    expect(result.messages.map(m => m.canQualify)).toEqual([true, false, false]);
  });
  it("orders by sent time and gives a refusal precedence on a tie", () => {
    const result = analyzeConversation([{ ...email("Please send pricing", 4), sentAt: at(1) }],
      [email("No thanks", 1)], at(5));
    expect(result.summary.segment).toBe("Declined");
  });
  it("does not qualify based on a partial history", () => {
    const list = Array.from({ length: HISTORY_LIMIT + 1 }, (_, i) => email("Thanks", i));
    expect(analyzeConversation(list, [], at(300)).summary).toMatchObject({ blocked: true, incomplete: true });
    expect(analyzeConversation(list.slice(1), [], at(300)).summary.incomplete).toBe(false);
  });
  it("does not offer a shortcut on future messages", () => {
    const result = analyzeConversation([email("Send a quote", 6)], [], at(5));
    expect(result.summary).toMatchObject({ blocked: true, incomplete: true, evidence: null });
    expect(result.messages).toHaveLength(0);
  });
  it("flags evidence beyond the text scan limit", () => {
    expect(analyze("x".repeat(8200) + " Please stop").summary.blocked).toBe(true);
  });
});
