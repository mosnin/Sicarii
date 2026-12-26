// The email style rules (Card 0020, gap row 25): every rule, its edge cases,
// and the one-rewrite-then-drop flow.

import { describe, it, expect, vi } from "vitest";
import {
  countWords,
  findAiPhrases,
  kindForStep,
  lintEmail,
  openingSentence,
  rewriteOnce,
  WORD_CAPS,
  type EmailDraft,
} from "@/lib/outreach/email-style";

const good: EmailDraft = {
  subject: "four open sdr roles",
  body: "Hi Sam,\n\nYour careers page lists four SDR roles opened this month. Ramp time is usually where that plan slips. Scalar books the first meetings while the new hires learn the product.\n\nWorth a look?",
};
const codes = (d: EmailDraft, k: Parameters<typeof lintEmail>[1] = "first") => lintEmail(d, k).map((v) => v.code);
const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");

describe("lintEmail", () => {
  it("passes a clean first email", () => {
    expect(lintEmail(good, "first")).toEqual([]);
  });

  it("rejects em and en dashes, other dash characters, spaced hyphens and double hyphens", () => {
    for (const bad of ["Your site \u2014 nice.", "Pages 3\u20135 of your docs.", "Your team - nice work.", "Your team--nice.", "Your plan \u2015 bold."]) {
      expect(codes({ ...good, body: bad })).toContain("dash");
    }
    expect(codes({ ...good, subject: "q3 \u2013 plans" })).toContain("dash");
  });

  it("allows hyphenated words", () => {
    expect(codes({ ...good, body: "Your follow-up flow is two-step today. Worth a look?" })).not.toContain("dash");
  });

  it("rejects exclamation marks in subject or body", () => {
    expect(codes({ ...good, body: "Your new office looks great!" })).toContain("exclamation");
    expect(codes({ ...good, subject: "congrats!" })).toContain("exclamation");
  });

  it("rejects markdown: bold, headings, bullets, numbered lists, links, code", () => {
    const cases = [
      "Your **pricing** page is clear.",
      "# Heading\nYour site is clear.",
      "Your options:\n- one\n- two",
      "Your options:\n* one",
      "Your options:\n\u2022 one",
      "Your options:\n1. one\n2. two",
      "Your options:\n1) one",
      "Your site [here](https://x.com) is clear.",
      "Your `config` is clear.",
    ];
    for (const body of cases) expect(codes({ ...good, body })).toContain("markdown");
  });

  it("rejects AI-tell phrases on word boundaries, case-insensitively, with curly apostrophes", () => {
    expect(codes({ ...good, body: "I hope this email finds you well. Your site is clear." })).toContain("ai_phrase");
    expect(codes({ ...good, body: "Your team should delve into this." })).toContain("ai_phrase");
    expect(codes({ ...good, body: "Your team might touch base later." })).toContain("ai_phrase");
    expect(codes({ ...good, body: "In today\u2019s fast-paced market, your site stands out." })).toContain("ai_phrase");
    expect(findAiPhrases("Let me circle back on this")).toContain("circle back");
    expect(findAiPhrases("GAME CHANGER for you")).toContain("game changer");
    // Not a match inside another word.
    expect(findAiPhrases("Your delvekit repo")).toEqual([]);
  });

  it("enforces the word cap per kind", () => {
    expect(WORD_CAPS).toEqual({ first: 60, follow_up: 50, breakup: 30, reply: 120, lead_answer: 120 });
    const at = (n: number) => ({ subject: "hello there", body: `Your ${words(n - 1)}.` });
    expect(codes(at(60), "first")).not.toContain("too_long");
    expect(codes(at(61), "first")).toContain("too_long");
    expect(codes(at(50), "follow_up")).not.toContain("too_long");
    expect(codes(at(51), "follow_up")).toContain("too_long");
    expect(codes(at(30), "breakup")).not.toContain("too_long");
    expect(codes(at(31), "breakup")).toContain("too_long");
    expect(codes(at(120), "reply")).not.toContain("too_long");
    expect(codes(at(121), "lead_answer")).toContain("too_long");
  });

  it("allows at most one question mark", () => {
    expect(codes({ ...good, body: "Your team is growing. Worth a look?" })).not.toContain("too_many_questions");
    expect(codes({ ...good, body: "Your team is growing? Worth a look?" })).toContain("too_many_questions");
  });

  it("rejects an opening sentence about the sender, after the greeting", () => {
    for (const body of [
      "I noticed your site. Worth a look?",
      "Hi Sam,\n\nWe help teams like yours. Worth a look?",
      "Hi Sam, my name is Alex. Worth a look?",
      "Our platform helps. Worth a look?",
      "I\u2019m the founder of X. Worth a look?",
      "This is Alex from X.",
    ]) {
      expect(codes({ ...good, body })).toContain("opens_with_sender");
    }
    // "It", "In", "Weekly" are not sender openers.
    for (const body of ["It looks like your team doubled.", "In March your blog went quiet.", "Weekly demos fill your calendar."]) {
      expect(codes({ ...good, body })).not.toContain("opens_with_sender");
    }
  });

  it("finds the opening sentence past a greeting line", () => {
    expect(openingSentence("Hi Sam,\n\nYour site is fast. We can help.")).toBe("Your site is fast.");
    expect(openingSentence("Sam,\nYour site is fast.")).toBe("Your site is fast.");
  });

  it("rejects placeholders, long subjects and a fake Re: on a first email", () => {
    expect(codes({ ...good, body: "Hi {{first_name}}, your site is fast." })).toContain("placeholder");
    expect(codes({ ...good, body: "Your work at [Company] is great." })).toContain("placeholder");
    expect(codes({ ...good, subject: "one two three four five six seven eight nine" })).toContain("subject_too_long");
    expect(codes({ ...good, subject: "Re: quick note" }, "first")).toContain("fake_reply");
    expect(codes({ ...good, subject: "Re: four open sdr roles", body: "Your new roles are still open. Worth a look?" }, "follow_up")).not.toContain("fake_reply");
  });

  it("flags empty drafts", () => {
    expect(codes({ subject: "", body: "" })).toContain("empty");
  });
});

describe("helpers", () => {
  it("counts words, ignoring stray punctuation", () => {
    expect(countWords("Hi Sam, - your site.")).toBe(4);
    expect(countWords("   ")).toBe(0);
  });

  it("maps steps to kinds: first, follow-ups, breakup last", () => {
    expect(kindForStep(0, 3)).toBe("first");
    expect(kindForStep(1, 3)).toBe("follow_up");
    expect(kindForStep(2, 3)).toBe("breakup");
    expect(kindForStep(1, 2)).toBe("breakup");
    expect(kindForStep(0, 1)).toBe("first");
  });
});

describe("rewriteOnce", () => {
  const bad: EmailDraft = { subject: "hi!", body: "I hope this email finds you well." };

  it("returns the first draft when it passes (one call)", async () => {
    const write = vi.fn().mockResolvedValue(good);
    const r = await rewriteOnce(write, "first");
    expect(r.draft).toEqual(good);
    expect(r.attempts).toBe(1);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("retries once with the violations listed and accepts a passing rewrite", async () => {
    const write = vi.fn().mockResolvedValueOnce(bad).mockResolvedValueOnce(good);
    const r = await rewriteOnce(write, "first");
    expect(r.draft).toEqual(good);
    expect(r.attempts).toBe(2);
    const [violations, previous] = write.mock.calls[1];
    expect(previous).toEqual(bad);
    expect((violations as { code: string }[]).map((v) => v.code)).toEqual(expect.arrayContaining(["exclamation", "ai_phrase", "opens_with_sender"]));
  });

  it("drops the draft when the rewrite still fails (never a third call)", async () => {
    const write = vi.fn().mockResolvedValue(bad);
    const r = await rewriteOnce(write, "first");
    expect(r.draft).toBeNull();
    expect(r.last).toEqual(bad);
    expect(r.violations.length).toBeGreaterThan(0);
    expect(write).toHaveBeenCalledTimes(2);
  });
});
