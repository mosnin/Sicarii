import { describe, expect, it } from "vitest";
import { gmailWindow } from "@/lib/outreach/providers/gmail-window";

const json = (v: unknown) => Response.json(v);
const group = (id: string, ids: string[]) => ({ id, messagesAdded: ids.map((id) => ({ message: { id } })) });
const list = (n: number) => Array.from({ length: n }, (_, i) => "message-" + (i + 1));
const path = (request: string) => new URL(request, "https://local.test");

describe("Gmail continuation", () => {
  it("keeps a fixed search window until the whole initial listing has landed", async () => {
    const messages = list(845);
    const since = new Set();
    let resets = 0,
      expired = false;
    const read = async (req: string) => {
      const { pathname, searchParams: q } = path(req);
      if (pathname === "/profile") return json({ historyId: "9007199254741001" });
      expect(pathname).toBe("/messages");
      since.add(q.get("q"));
      const i = Number(q.get("pageToken"));
      const size = Number(q.get("maxResults"));
      if (i === 200 && !expired) {
        expired = true;
        return new Response(null, { status: 400 });
      }
      return json({
        messages: messages.slice(i, i + size).map((id) => ({ id })),
        ...(i + size < messages.length && { nextPageToken: String(i + size) }),
      });
    };
    const seen = new Set<string>();
    let cursor: string | null = null;
    for (let i = 0; i < 10; i++) {
      const r = await gmailWindow(read, cursor);
      if (r.reset) resets++;
      expect(r.ids.length).toBeLessThanOrEqual(200);
      r.ids.forEach((id) => seen.add(id));
      cursor = r.cursor;
      if (!r.more) break;
    }
    expect({ resets, expired, since: since.size, cursor }).toEqual({
      resets: 1,
      expired: true,
      since: 1,
      cursor: "9007199254741001",
    });
    expect([...seen]).toEqual(messages);
  });

  it("handles arbitrarily split history records, overlaps and deletion between polls", async () => {
    const messages = list(3724);
    const base = BigInt("9007199254741011");
    const changes = [
      group(String(base + BigInt(1)), messages.slice(0, 1273)),
      group(String(base + BigInt(5)), messages.slice(1170, 1477)),
      group(String(base + BigInt(9)), messages.slice(1477, 3312)),
      group(String(base + BigInt(10)), messages.slice(3312)),
    ];
    const read = async (req: string) => {
      const start = BigInt(path(req).searchParams.get("startHistoryId")!);
      const history = changes
        .filter((v) => BigInt(v.id) > start)
        .slice(path(req).searchParams.has("pageToken") ? 2 : 0);
      return json({
        history: history.slice(0, 2),
        historyId: String(base + BigInt(10)),
        ...(history.length > 2 && { nextPageToken: "next" }),
      });
    };
    const seen = new Set<string>();
    let cursor = String(base),
      more = true;
    for (let i = 0; i < 24 && more; i++) {
      const page = await gmailWindow(read, cursor);
      expect(page.ids.length).toBeLessThanOrEqual(500);
      page.ids.forEach((m) => seen.add(m));
      if (i === 0) changes[0].messagesAdded.shift();
      expect(page.reset).toBe(false);
      more = page.more;
      cursor = page.cursor;
    }
    expect([more, cursor, seen.size]).toEqual([false, String(base + BigInt(10)), messages.length]);
    expect([...seen]).toEqual(messages);
  });

  it("carries over empty pages and resets observation on a lost history ID", async () => {
    const empty = await gmailWindow(
      async (req) =>
        json({ historyId: "30", nextPageToken: String(Number(path(req).searchParams.get("pageToken")) + 1) }),
      "2",
    );
    expect(empty.more).toBe(true);
    expect(JSON.parse(empty.cursor)).toMatchObject({ history: "2", token: "8" });
    const page = await gmailWindow(
      async (req) =>
        req.startsWith("/history")
          ? new Response(null, { status: 404 })
          : req === "/profile"
            ? json({ historyId: "101" })
            : json({ messages: [{ id: "replayed" }] }),
      empty.cursor,
    );
    expect(page).toEqual({ ids: ["replayed"], more: false, cursor: "101", reset: true });
  });

  it("keeps old progress after incomplete or reversed history", async () => {
    for (const response of [
      {},
      { historyId: "4" },
      { historyId: "12", history: [group("10", ["a"]), group("8", ["b"])] },
      { historyId: "12", history: [group("14", ["a"])] },
      { historyId: "11", history: [{ messagesAdded: [] }] },
    ]) {
      await expect(gmailWindow(async () => json(response), "5")).rejects.toThrow();
    }
  });
});
