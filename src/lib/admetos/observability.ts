import { currentTraceparent, parseTraceparent, withTraceparent } from "./trace";
import { exportAfterResponse, recorder } from "./trace-export";
import {
  APP,
  MAIL_KEYS,
  MAIL_RUNS,
  OPERATIONS,
  validCounters,
  type MailRun,
  type Span,
  type TraceError,
} from "./span-wire";

function errorClass(status?: number): TraceError {
  switch (status) {
    case 401:
    case 403:
      return "denied";
    case 404:
      return "missing";
    case 408:
    case 504:
      return "deadline";
    case 409:
      return "conflict";
    case 429:
      return "throttled";
    default:
      return !status ? "exception" : status >= 500 ? "unavailable" : "invalid";
  }
}

type Totals = {
  checked: number;
  completed: number;
  flagged?: number;
  errors?: number;
  interrupted?: boolean;
};
type Summarize<T> = (result: T) => Totals;
const batches = new Set<string>(MAIL_RUNS);
export function observedBatch<T>(name: MailRun, fn: () => Promise<T>, summarize: Summarize<T>) {
  return observed(name, fn, currentTraceparent(), 1, summarize);
}

// Only known operations and bounded enums enter spans. Never export arguments,
// identities, body text, response headers, query strings or error messages.
export async function observed<T>(
  name: string,
  fn: () => Promise<T>,
  incoming = currentTraceparent(),
  kind: Span["kind"] = 1,
  summarize?: Summarize<T>,
) {
  return withTraceparent(incoming, async () => {
    const trace = currentTraceparent()!.split("-");
    if (!OPERATIONS.has(name) || (parseInt(trace[3], 16) & 1) === 0) return fn();
    const queue = recorder();
    if (!queue) return fn();
    const start = Date.now();
    let status: number | undefined;
    let reason: TraceError | undefined;
    let counts: number[] = [];
    try {
      const result = await fn();
      if (result instanceof Response) {
        status = result.status;
        if (status >= 400) reason = errorClass(status);
      } else if (
        name === "scalar.events.publish" &&
        result &&
        typeof result === "object" &&
        "kind" in result &&
        result.kind !== "ok"
      ) {
        reason = result.kind === "retry" ? "unavailable" : "denied";
      } else if (
        result !== null &&
        typeof result === "object" &&
        (("isError" in result && result.isError === true) ||
          (name.startsWith("scalar.agent.") && "error" in result && result.error))
      ) {
        reason = "tool_error";
      }
      if (summarize && batches.has(name) && kind === 1 && status === undefined) {
        try {
          const m = summarize(result);
          const values = [
            m.checked,
            m.completed,
            m.flagged ?? 0,
            m.errors ?? 0,
            m.interrupted === true ? 1 : 0,
          ];
          if (validCounters(values)) {
            counts = values;
            if (values[3] && !reason) reason = "unavailable";
          }
        } catch {
          // A reporting error cannot replay a completed job.
          console.warn("scalar.queue_summary_unavailable");
        }
      }
      return result;
    } catch (err) {
      if (
        err instanceof Error &&
        "status" in err &&
        typeof err.status === "number" &&
        Number.isInteger(err.status) &&
        err.status >= 400 &&
        err.status < 600
      )
        status = err.status;
      reason =
        err instanceof Error && ["TimeoutError", "AbortError"].includes(err.name)
          ? "deadline"
          : errorClass(status);
      throw err;
    } finally {
      try {
        const parent =
          incoming && parseTraceparent(incoming) ? incoming.trim().toLowerCase().split("-") : null;
        const span: Span = {
          traceId: trace[1],
          spanId: trace[2],
          name,
          kind,
          ...(parent && parent[1] === trace[1] ? { parentSpanId: parent[2] } : {}),
          attributes: [APP],
          startTimeUnixNano: String(start) + "000000",
          endTimeUnixNano: String(Math.max(start, Date.now())) + "000000",
          status: { code: reason ? 2 : 1 },
        };
        if (status)
          span.attributes.push({ key: "http.response.status_code", value: { intValue: String(status) } });
        if (reason) span.attributes.push({ key: "error.type", value: { stringValue: reason } });
        for (const [index, n] of counts.entries())
          span.attributes.push({ key: MAIL_KEYS[index], value: { intValue: String(n) } });
        queue.add(span);
        await exportAfterResponse(queue);
      } catch {
        console.warn("scalar.trace_unavailable");
      }
    }
  });
}
