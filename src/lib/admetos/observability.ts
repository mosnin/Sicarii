import { withTraceparent, currentTraceparent } from "./trace";

// Only operation constants enter OTLP. Never include tool parameters, user identifiers,
// record keys, error messages, bearer tokens, content, or raw provider responses.
export async function observed<T>(name: string, fn: () => Promise<T>, incoming = currentTraceparent()) {
  return withTraceparent(incoming, async () => {
    const trace = currentTraceparent()!.split("-");
    const start = Date.now();
    let success = false;
    try {
      const result = await fn();
      success = result instanceof Response ? result.ok : !(result as { isError?: boolean } | undefined)?.isError;
      return result;
    } finally {
      const elapsedMs = Date.now() - start;
      if ((parseInt(trace[3], 16) & 1) === 1) {
        const span = {
          traceId: trace[1],
          spanId: trace[2],
          ...(incoming?.split("-")[1] === trace[1] ? { parentSpanId: incoming.split("-")[2] } : {}),
          name,
          kind: 1,
          attributes: [{ key: "admetos.app", value: { stringValue: "scalar" } }],
          startTimeUnixNano: String(start) + "000000",
          endTimeUnixNano: String(start + elapsedMs) + "000000",
          status: { code: success ? 1 : 2 },
        };
        await exportSpan(span).catch(() => console.warn("scalar.trace_export_unavailable"));
      }
    }
  });
}
async function exportSpan(span: object) {
  const base = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  const target =
    process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || (base && base.replace(/\/$/, "") + "/v1/traces");
  if (!target || new URL(target).protocol !== "https:") return;
  const headers = new Headers({ "content-type": "application/json" });
  for (const pair of (process.env.OTEL_EXPORTER_OTLP_HEADERS ?? "").split(",")) {
    const i = pair.indexOf("=");
    if (i > 0) headers.set(pair.slice(0, i).trim(), decodeURIComponent(pair.slice(i + 1).trim()));
  }
  const resource = { attributes: [{ key: "service.name", value: { stringValue: "scalar" } }] };
  const body = { resourceSpans: [{ resource, scopeSpans: [{ scope: { name: "scalar.sales" }, spans: [span] }] }] };
  const result = await fetch(target, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(750),
    redirect: "error",
  });
  if (!result.ok) throw new Error("OTLP rejected");
}
