// Footer, List-Unsubscribe and the signed unsubscribe token; plus the MIME
// builder's header safety and the OAuth state signature.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { buildFooter, signUnsubscribeToken, unsubscribeHeaders, verifyUnsubscribeToken } from "@/lib/outreach/footer";
import { buildMime, signState, verifyState } from "@/lib/outreach/providers/shared";

const settings = { postalAddress: "1 Main St, Springfield, IL 62701", optOutLine: "Reply stop and I won't write again." };

beforeEach(() => {
  vi.stubEnv("MAIL_OAUTH_STATE_SECRET", "test-secret-test-secret-123456");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.com");
});
afterEach(() => vi.unstubAllEnvs());

describe("footer", () => {
  it("adds opt-out line and postal address to cold email only", () => {
    expect(buildFooter("COLD", settings)).toContain("1 Main St");
    expect(buildFooter("FOLLOW_UP", settings)).toContain("Reply stop");
    expect(buildFooter("REPLY", settings)).toBe("");
    expect(buildFooter("LEAD_ANSWER", settings)).toBe("");
  });

  it("List-Unsubscribe carries mailto + a signed one-click URL, and the POST header", () => {
    const h = unsubscribeHeaders("COLD", "user-1", "Jordan@Acme.com", "sam@scalar.dev");
    expect(h["List-Unsubscribe"]).toMatch(/^<mailto:sam@scalar\.dev\?subject=unsubscribe>, <https:\/\/app\.example\.com\/api\/outreach\/unsubscribe\?t=/);
    expect(h["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(unsubscribeHeaders("REPLY", "user-1", "a@b.com", "sam@scalar.dev")).toEqual({});
  });

  it("falls back to mailto only when no signing secret is set", () => {
    vi.stubEnv("MAIL_OAUTH_STATE_SECRET", "");
    expect(unsubscribeHeaders("COLD", "u", "a@b.com", "s@x.com")).toEqual({ "List-Unsubscribe": "<mailto:s@x.com?subject=unsubscribe>" });
  });
});

describe("unsubscribe token", () => {
  it("round-trips and lowercases the address", () => {
    const t = signUnsubscribeToken({ u: "user-1", e: "Jordan@Acme.com" });
    expect(verifyUnsubscribeToken(t)).toEqual({ u: "user-1", e: "jordan@acme.com" });
  });

  it("rejects a tampered payload or signature", () => {
    const t = signUnsubscribeToken({ u: "user-1", e: "a@b.com" });
    const [body, sig] = t.split(".");
    const forged = Buffer.from(JSON.stringify({ u: "user-2", e: "a@b.com" })).toString("base64url");
    expect(verifyUnsubscribeToken(`${forged}.${sig}`)).toBeNull();
    expect(verifyUnsubscribeToken(`${body}.${sig.slice(0, -2)}xx`)).toBeNull();
    expect(verifyUnsubscribeToken("garbage")).toBeNull();
    expect(verifyUnsubscribeToken(null)).toBeNull();
  });

  it("is not interchangeable with an OAuth state", () => {
    const state = signState({ u: "user-1", n: "n", p: "google", t: Date.now() });
    expect(verifyUnsubscribeToken(state)).toBeNull();
  });
});

describe("OAuth state", () => {
  it("verifies fresh state for the right provider only", () => {
    const now = Date.now();
    const raw = signState({ u: "user-1", n: "nonce", p: "google", t: now });
    expect(verifyState(raw, "google", now)?.u).toBe("user-1");
    expect(verifyState(raw, "microsoft", now)).toBeNull();
    expect(verifyState(raw, "google", now + 16 * 60_000)).toBeNull();
  });
});

describe("buildMime", () => {
  it("strips CR/LF so no header can be injected, and threads replies", () => {
    const mime = buildMime(
      {
        from: { email: "sam@scalar.dev", name: "Sam" },
        to: "jordan@acme.com",
        subject: "Hello\r\nBcc: victim@x.com",
        text: "Body",
        inReplyTo: "<abc@acme.com>",
        headers: { "List-Unsubscribe": "<mailto:x@y.com>", "Bad Header": "x" },
      },
      "<id@scalar.dev>",
    );
    const headerBlock = mime.split("\r\n\r\n")[0];
    expect(headerBlock).not.toMatch(/^Bcc:/m);
    expect(headerBlock).toContain("Subject: Hello Bcc: victim@x.com");
    expect(headerBlock).toContain("In-Reply-To: <abc@acme.com>");
    expect(headerBlock).toContain("References: <abc@acme.com>");
    expect(headerBlock).toContain("List-Unsubscribe: <mailto:x@y.com>");
    expect(headerBlock).not.toContain("Bad Header");
    expect(headerBlock).toContain("Message-ID: <id@scalar.dev>");
  });

  it("encodes non-ASCII subjects and adds an HTML twin only with a signature", () => {
    const plain = buildMime({ from: { email: "a@b.com" }, to: "c@d.com", subject: "Café", text: "x" }, "<1@b.com>");
    expect(plain).toContain("Subject: =?UTF-8?B?");
    expect(plain).not.toContain("multipart/alternative");
    const signed = buildMime({ from: { email: "a@b.com" }, to: "c@d.com", subject: "Hi", text: "x <y>", signatureHtml: "<img src=x>" }, "<1@b.com>");
    expect(signed).toContain("multipart/alternative");
  });
});
