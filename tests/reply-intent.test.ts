import { describe, it, expect } from "vitest";
import { classifyReply, isEngaged } from "@/lib/signals/reply";
import { admit, type SignalTarget } from "@/lib/signals/core";
import { detectFromScalar } from "@/lib/signals/detectors";

describe("inbound reply evidence", () => {
  it.each([
    ["Please stop reaching out.", "opt_out"], ["Please don't follow up again.", "opt_out"],
    ["Stop following up", "opt_out"], ["Thanks, received.", "neutral"],
    ["We went with your competitor.", "declined"], ["We've signed with someone else.", "declined"],
    ["We chose a different vendor. Please send pricing.", "declined"],
    ["Stop, please.", "opt_out"], ["No, thank you", "declined"], ["Leave me alone", "opt_out"],
    ["STOP", "opt_out"], ["Please don’t contact us again", "opt_out"],
    ["Can you send pricing? Please remove me.", "opt_out"],
    ["I am currently away, back Monday", "automated"],
    ["No thanks, please send the proposal elsewhere", "declined"],
    ["Thanks\nOn Thursday Jordan wrote:\nPlease send pricing", "neutral"],
    ["OK<blockquote>Send the contract</blockquote>", "neutral"],
    ["Not ready to buy", "declined"], ["Let's move forward", "buying"],
    ["Can you share a quote?", "buying"], ["👍", "neutral"],
  ])("classifies %s", (body, expected) => {
    const actual = classifyReply({ body });
    expect(actual).toBe(expected);
    expect(isEngaged(actual)).toBe(["neutral", "buying"].includes(expected));
  });

  it("never treats an inherited subject as buying intent", () => {
    expect(classifyReply({ subject: "Re: book a demo", body: "Thanks" })).toBe("neutral");
    expect(classifyReply({ subject: "Automatic reply", body: "Send pricing" })).toBe("automated");
  });

  it("drops outbound, automatic and negative messages and stores no content", () => {
    const target: SignalTarget = { type: "contact", id: "c1", name: null, email: null, company: null, entityId: null, companyDomain: null };
    const now = new Date("2026-11-01T12:00:00Z");
    const common = { direction: "INBOUND" as const, sentAt: null, createdAt: now, channel: "X" };
    const candidates = detectFromScalar(target, {
      emails: [
        { ...common, id: "1", body: "Please send pricing for private-project" },
        { ...common, id: "2", subject: "Automatic reply" },
        { ...common, id: "3", direction: "OUTBOUND", body: "Send pricing" },
      ],
      social: [
        { ...common, id: "4", body: "Not interested" },
        { ...common, id: "5", body: "Unsubscribe" },
        { ...common, id: "6", body: "Thanks private-project" },
      ],
      calls: [], deals: [],
    });
    const signals = admit(target, candidates, new Set(), now);
    expect(signals.map(s => [s.ref, s.score])).toEqual([["email:1", 90], ["social:6", 35]]);
    expect(JSON.stringify(signals)).not.toContain("private-project");
  });
});
