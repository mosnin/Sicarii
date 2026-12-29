import { createHash } from "node:crypto";
import { z } from "zod";

// Only Gmail page tokens and provider identifiers belong in this cursor.
// Partial records carry a prefix check so a changed page cannot silently
// skip new messages. Replaying a page is safe at the message store.
const id = z.string().regex(/^[0-9]{1,32}$/);
const token = z.string().min(1).max(8192);
const progress = z
  .object({
    v: z.literal(1),
    history: id,
    token: token.optional(),
    first: z.number().int().nonnegative().optional(),
    part: z.object({ id, offset: z.number().int().positive(), digest: z.string().length(64) }).optional(),
  })
  .strict();
const key = z.string().min(1).max(512);
const firstList = z.object({
  messages: z
    .array(z.object({ id: key }))
    .max(100)
    .optional(),
  nextPageToken: token.optional(),
});
const changeList = z.object({
  history: z
    .array(
      z.object({
        id,
        messagesAdded: z.array(z.object({ message: z.object({ id: key }) })).optional(),
      }),
    )
    .optional(),
  nextPageToken: token.optional(),
  historyId: id,
});

type Progress = z.infer<typeof progress>;
type Read = (path: string) => Promise<Response>;
type Window = { ids: string[]; cursor: string; more: boolean; reset: boolean };
const firstCap = 200;
const deltaCap = 500;
const maxPages = 8;
const day = 86400;

const encode = (p: Progress) => JSON.stringify(progress.parse(p));
async function initial(read: Read): Promise<Progress> {
  const first = Math.floor(Date.now() / 1000) - 14 * day;
  const response = await read("/profile");
  if (!response.ok) throw new Error("Gmail could not begin an inbox sync.");
  const { historyId } = z.object({ historyId: id }).parse(await response.json());
  return { v: 1, history: historyId, first };
}

async function list(read: Read, p: Progress, reset: boolean): Promise<Window> {
  const ids: string[] = [];
  let page = p.token;
  for (let i = 0; i < maxPages; i++) {
    const q = new URLSearchParams({
      q: `after:${p.first} -in:chats`,
      maxResults: String(Math.min(100, firstCap - ids.length)),
    });
    if (page) q.set("pageToken", page);
    const response = await read(`/messages?${q}`);
    if ((response.status === 400 || response.status === 410) && p.token && !i) {
      return list(read, { ...p, token: undefined }, reset);
    }
    if (!response.ok) throw new Error("Gmail could not continue the inbox listing.");
    const result = firstList.parse(await response.json());
    for (const m of result.messages ?? []) ids.push(m.id);
    if (ids.length > firstCap) throw new Error("Gmail returned more messages than requested.");
    page = result.nextPageToken;
    if (!page) return { ids, cursor: p.history, more: false, reset };
    if (ids.length === firstCap) break;
  }
  return { ids, cursor: encode({ ...p, token: page }), more: true, reset };
}

const fingerprint = (ids: string[]) => createHash("sha256").update(JSON.stringify(ids)).digest("hex");

// History IDs are ordered decimal strings, with gaps. Commit the last
// complete record when a batch fills. A history page can contain far more
// messages than its record count, including in a single change.
async function history(read: Read, p: Progress): Promise<Window> {
  const ids = new Set<string>();
  let page = p.token,
    part = p.part;
  let done = p.history;
  for (let i = 0; i < maxPages; i++) {
    const q = new URLSearchParams({
      startHistoryId: p.history,
      historyTypes: "messageAdded",
      maxResults: "250",
    });
    if (page) q.set("pageToken", page);
    const response = await read(`/history?${q}`);
    if (response.status === 404) return list(read, await initial(read), true);
    if ((response.status === 400 || response.status === 410) && p.token && !i)
      return history(read, { v: 1, history: p.history });
    if (!response.ok) throw new Error("Gmail could not continue the inbox history.");
    const result = changeList.parse(await response.json());
    const changes = result.history ?? [];
    if (part && !changes.length) throw new Error("A partial Gmail record is unavailable.");
    for (const h of changes) {
      if (BigInt(h.id) <= BigInt(done) || BigInt(h.id) > BigInt(result.historyId))
        throw new Error("Invalid Gmail history order.");
      const current = (h.messagesAdded ?? []).map((a) => a.message.id);
      let start = 0;
      if (part) {
        if (
          h.id === part.id &&
          current.length >= part.offset &&
          fingerprint(current.slice(0, part.offset)) === part.digest
        )
          start = part.offset;
        part = undefined;
      }
      for (let j = start; j < current.length; j++) {
        if (ids.size >= deltaCap) {
          const next =
            j > 0
              ? encode({
                  v: 1,
                  history: done,
                  part: { id: h.id, offset: j, digest: fingerprint(current.slice(0, j)) },
                })
              : done;
          return { ids: [...ids], cursor: next, more: true, reset: false };
        }
        ids.add(current[j]);
      }
      done = h.id;
    }
    if (BigInt(result.historyId) < BigInt(done)) throw new Error("Gmail returned an older cursor.");
    page = result.nextPageToken;
    if (!page) return { ids: [...ids], cursor: result.historyId, more: false, reset: false };
    if (ids.size >= deltaCap || i + 1 === maxPages) {
      const next = done !== p.history ? done : encode({ v: 1, history: done, token: page });
      return { ids: [...ids], cursor: next, more: true, reset: false };
    }
  }
  throw new Error("Gmail history did not make progress.");
}

export async function gmailWindow(read: Read, cursor: string | null): Promise<Window> {
  if (!cursor) return list(read, await initial(read), true);
  const p = cursor.startsWith("{")
    ? progress.parse(JSON.parse(cursor))
    : { v: 1 as const, history: id.parse(cursor) };
  if ("first" in p && p.first !== undefined) return list(read, p, false);
  return history(read, p);
}
