import { after } from "next/server";
import { AUDIENCE, INGEST, TRACE_BATCH, TRACE_QUEUE, packet, type Span } from "./span-wire";

type Destination = { url: string; headers: Headers; identity: boolean };

// The standard OTLP configuration remains portable. A dedicated, exact
// destination is the only endpoint eligible for Vercel workload identity.
export function destination(env: NodeJS.ProcessEnv = process.env): Destination | null {
  const base = env.OTEL_EXPORTER_OTLP_ENDPOINT;
  const target = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || (base && base.replace(/\/$/, "") + "/v1/traces");
  if (!target) return null;
  try {
    const url = new URL(target);
    if (url.protocol !== "https:" || url.username || url.password || url.hash) return null;
    const identity = url.href === INGEST;
    const headers = new Headers();
    if (
      url.origin === AUDIENCE &&
      (!identity || env.VERCEL !== "1" || env.VERCEL_ENV !== "production" || env.OTEL_EXPORTER_OTLP_HEADERS)
    )
      return null;
    for (const item of (env.OTEL_EXPORTER_OTLP_HEADERS ?? "").split(",")) {
      if (!item.trim()) continue;
      const i = item.indexOf("=");
      if (i <= 0) return null;
      headers.set(item.slice(0, i).trim(), decodeURIComponent(item.slice(i + 1).trim()));
    }
    headers.set("content-type", "application/json");
    return { url: url.href, headers, identity };
  } catch {
    return null;
  }
}

async function transmit(target: Destination, batch: Span[]) {
  const headers = new Headers(target.headers);
  const signal = AbortSignal.timeout(5000);
  if (target.identity) {
    const { getVercelOidcToken } = await import("@vercel/oidc");
    const jwt = await getVercelOidcToken({ audience: AUDIENCE, signal });
    headers.set("authorization", "Bearer " + jwt);
  }
  const response = await fetch(target.url, {
    method: "POST",
    headers,
    body: JSON.stringify(packet(batch)),
    redirect: "error",
    signal,
  });
  void response.body?.cancel().catch(() => {});
  if (!response.ok) throw new Error("Trace export rejected");
}

export class TraceQueue {
  private readonly queue: Span[] = [];
  private inFlight?: Promise<void>;
  private dropped = 0;
  private sent = 0;
  private failed = 0;
  private pendingWarning = 0;
  constructor(private send: (batch: Span[]) => Promise<void>) {}

  stats() {
    return { queued: this.queue.length, dropped: this.dropped, sent: this.sent, failed: this.failed };
  }
  add(span: Span) {
    if (this.queue.length >= TRACE_QUEUE) {
      this.queue.shift();
      this.dropped++;
      this.pendingWarning++;
    }
    this.queue.push(span);
  }

  // Work is bounded both by memory and by elapsed time. Failed batches are
  // never retried. The application audit log records actual sales actions.
  private async drain() {
    const until = Date.now() + 5000;
    if (this.pendingWarning) {
      console.warn("scalar.trace_dropped", this.pendingWarning);
      this.pendingWarning = 0;
    }
    for (let n = 0; n < TRACE_QUEUE / TRACE_BATCH && this.queue.length && Date.now() < until; n++) {
      const chunk = this.queue.splice(0, TRACE_BATCH);
      try {
        await this.send(chunk);
        this.sent += chunk.length;
      } catch {
        this.failed += chunk.length;
        console.warn("scalar.trace_export_unavailable", chunk.length);
        return;
      }
    }
  }
  flush(): Promise<void> {
    if (!this.inFlight) {
      this.inFlight = this.drain().finally(() => {
        this.inFlight = undefined;
      });
    }
    return this.inFlight;
  }
}

let active: { url: string; recorder: TraceQueue } | undefined;
export function traceStats() {
  return active?.recorder.stats();
}

export function recorder(): TraceQueue | undefined {
  const env = process.env;
  if (!env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT && !env.OTEL_EXPORTER_OTLP_ENDPOINT) return;
  const target = destination(env);
  if (!target) return;
  if (active?.url === target.url) return active.recorder;
  const recorder = new TraceQueue(async (batch) => {
    const current = destination();
    if (!current || current.url !== target.url) throw new Error("Trace destination changed");
    await transmit(current, batch);
  });
  active = { url: target.url, recorder };
  return recorder;
}

// Next attaches the flush to the request lifecycle. Direct modules and CLI
// checks have no request context and flush their queue on return instead.
export function exportAfterResponse(queue: TraceQueue) {
  try {
    after(() => queue.flush());
  } catch {
    return queue.flush();
  }
}
