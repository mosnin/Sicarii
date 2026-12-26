// Social drafts: per-platform character limits and the playbook list.

import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { PLATFORM_LIMITS, SOCIAL_PLAYBOOKS, checkPostLength, postLength } from "@/lib/channels/social";

describe("platform limits", () => {
  it("are x 280, linkedin 3000, instagram 2200, facebook 63206", () => {
    expect(PLATFORM_LIMITS).toEqual({ x: 280, linkedin: 3000, instagram: 2200, facebook: 63206 });
  });

  it("accepts exactly the limit and refuses one over", () => {
    expect(checkPostLength("x", "a".repeat(280)).ok).toBe(true);
    expect(checkPostLength("x", "a".repeat(281))).toMatchObject({ ok: false, length: 281, limit: 280 });
    expect(checkPostLength("linkedin", "a".repeat(3000)).ok).toBe(true);
    expect(checkPostLength("instagram", "a".repeat(2201)).ok).toBe(false);
    expect(checkPostLength("facebook", "a".repeat(63206)).ok).toBe(true);
    expect(checkPostLength("x", "").ok).toBe(false);
  });

  it("counts an emoji as one character", () => {
    expect(postLength("hi \u{1F44B}")).toBe(4);
  });
});

describe("playbooks", () => {
  it("has the five playbooks with unique ids and no dashes in the copy", () => {
    expect(SOCIAL_PLAYBOOKS.map((p) => p.id)).toEqual(["customer-questions", "finished-work", "local-seasonal", "lessons-learned", "social-proof"]);
    const text = JSON.stringify(SOCIAL_PLAYBOOKS);
    expect(text).not.toMatch(new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`));
  });
});
