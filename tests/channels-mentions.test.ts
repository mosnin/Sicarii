// Mentions: URL dedupe per tenant, source parsing, Reddit 429 handled quietly,
// and the meeting stage rule (forward only).

import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { dedupeMentions, normalizeMentionUrl, searchHackerNews, searchReddit, searchGdelt, type FoundMention } from "@/lib/channels/mentions";
import { stageAfterMeeting } from "@/lib/channels/meetings";

const m = (url: string): FoundMention => ({ source: "web", url, title: null, snippet: null, author: null, publishedAt: null });

describe("normalizeMentionUrl", () => {
  it("drops tracking, fragments, www and trailing slashes", () => {
    expect(normalizeMentionUrl("http://WWW.Example.com/post/?utm_source=x&id=3#top")).toBe("https://example.com/post?id=3");
    expect(normalizeMentionUrl("https://example.com/")).toBe("https://example.com/");
    expect(normalizeMentionUrl("not a url")).toBeNull();
    expect(normalizeMentionUrl("javascript:alert(1)")).toBeNull();
  });
});

describe("dedupeMentions", () => {
  it("drops duplicates in the batch and URLs the tenant already has", () => {
    const out = dedupeMentions(
      [m("https://a.com/1"), m("https://www.a.com/1/"), m("https://a.com/2?utm_campaign=z"), m("https://a.com/3"), m("nope")],
      ["https://a.com/3"],
    );
    expect(out.map((x) => x.url)).toEqual(["https://a.com/1", "https://a.com/2"]);
  });
});

describe("sources", () => {
  it("parses Hacker News hits into item links", async () => {
    const fetcher = vi.fn<(u: string) => Promise<Response>>(async () =>
      Response.json({ hits: [{ objectID: "42", story_title: "Show HN: Scalar", comment_text: "<p>I use <b>Scalar</b></p>", author: "pg", created_at: "2026-12-08T10:00:00Z" }] }),
    );
    const r = await searchHackerNews("Scalar", fetcher);
    expect(r[0]).toMatchObject({ source: "hackernews", url: "https://news.ycombinator.com/item?id=42", title: "Show HN: Scalar", snippet: "I use Scalar", author: "pg" });
    expect(String(fetcher.mock.calls[0][0])).toContain("search_by_date");
  });

  it("treats a Reddit 429 as no results and sends a descriptive User-Agent", async () => {
    const fetcher = vi.fn<(u: string, init?: RequestInit) => Promise<Response>>(async () => new Response("slow down", { status: 429 }));
    expect(await searchReddit("Scalar", fetcher)).toEqual([]);
    const init = fetcher.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>)["User-Agent"]).toMatch(/Scalar-Mentions/);
  });

  it("quotes multi-word GDELT terms and reads seendate", async () => {
    const fetcher = vi.fn<(u: string) => Promise<Response>>(async () => Response.json({ articles: [{ url: "https://news.example/a", title: "A", seendate: "20261208T101500Z", domain: "news.example" }] }));
    const r = await searchGdelt("acme widgets", fetcher);
    expect(String(fetcher.mock.calls[0][0])).toContain(encodeURIComponent('"acme widgets"').replace(/%20/g, "+"));
    expect(r[0].publishedAt?.toISOString()).toBe("2026-12-08T10:15:00.000Z");
  });
});

describe("stageAfterMeeting", () => {
  it("moves forward to REPLYING only, never backward or out of a closed stage", () => {
    expect(stageAfterMeeting("NEW")).toBe("REPLYING");
    expect(stageAfterMeeting("ENGAGING")).toBe("REPLYING");
    expect(stageAfterMeeting("REPLYING")).toBeNull();
    expect(stageAfterMeeting("WON")).toBeNull();
    expect(stageAfterMeeting("LOST")).toBeNull();
  });
});
