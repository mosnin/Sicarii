import { Client } from "pg";
import { createHash } from "node:crypto";
import { pgConnection, prisma } from "@/lib/prisma";

// Postgres delivers NOTIFY after commit. Send an opaque invalidation only.
// All data is refetched through the authenticated workspace route.
export function audience(userId: string) {
  return createHash("sha256")
    .update("scalar:live:" + userId)
    .digest("hex");
}

// A committed mail action must never be retried because a live viewer
// disconnected. The periodic reader covers a missed notification.
export async function announceMail(userId:string) {
  if(!process.env.SCALAR_LIVE_POSTGRES_URL)return;
  try{
    await prisma.$executeRaw`SELECT pg_notify('scalar_sales_changed',${audience(userId)})`;
  }catch{
    // Reporting cannot change the outcome of a delivery.
  }
}

type Watcher = { key: string; refresh: () => void; close: () => void };
type Listener = { client: Client; ready: Promise<void>; watchers: Set<Watcher> };
let active: Listener | undefined;

// LISTEN requires a session connection. One per server process with viewers,
// never one per tab and never a connection to a transaction pooler.
function listener(url: string) {
  if (active) return active;
  const client = new Client({ ...pgConnection(url).pool, connectionTimeoutMillis: 3000 });
  const watchers = new Set<Watcher>();
  const close = () => {
    if (active?.client === client) active = undefined;
    for (const w of [...watchers]) w.close();
  };
  client.on("error", close);
  client.on("end", close);
  client.on("notification", (event) => {
    if (event.channel === "scalar_sales_changed") {
      for (const w of watchers) if (w.key === event.payload) w.refresh();
    }
  });
  const ready = client.connect().then(async () => {
    await client.query("LISTEN scalar_sales_changed");
  });
  active = { client, ready, watchers };
  return active;
}

export function liveResponse(userId: string, url: string, signal: AbortSignal) {
  const pool = listener(url);
  const encode = new TextEncoder();
  let cancel = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let debounce: ReturnType<typeof setTimeout> | undefined;
      const send = (text: string) => controller.enqueue(encode.encode(text));
      const ttl = setTimeout(() => cancel(), 50000);
      const heartbeat = setInterval(() => send(": alive\n\n"), 15000);
      const watcher: Watcher = {
        key: audience(userId),
        refresh: () => {
          if (!debounce)
            debounce = setTimeout(() => {
              debounce = undefined;
              send("data: refresh\n\n");
            }, 250);
        },
        close: () => cancel(),
      };
      pool.watchers.add(watcher);
      cancel = () => {
        if (!pool.watchers.delete(watcher)) return;
        clearTimeout(debounce);
        clearTimeout(ttl);
        clearInterval(heartbeat);
        signal.removeEventListener("abort", cancel);
        if (!pool.watchers.size) {
          if (active === pool) active = undefined;
          void pool.client.end().catch(() => {});
        }
        if (controller.desiredSize !== null) {
          try {
            controller.close();
          } catch {
            /* Browser already cancelled. */
          }
        }
      };
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
      void pool.ready
        .then(() => {
          if (pool.watchers.has(watcher)) send("retry: 3000\ndata: refresh\n\n");
        })
        .catch(cancel);
    },
    cancel() {
      cancel();
    },
  });
  return new Response(body, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "private, no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
