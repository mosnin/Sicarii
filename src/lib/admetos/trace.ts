/**
 * W3C trace context (traceparent) for everything Scalar sends to Admetos: the
 * token endpoint, the event bus, subscription calls, and the `traceparent`
 * attribute on each published envelope (CloudEvents distributed tracing, as the
 * Admetos events contract allows).
 *
 * A request that arrived with a traceparent (MCP, the Admetos webhook) runs its
 * work inside `withTraceparent`, so every outbound call and every event it
 * queues joins that trace as a child span. Anything else starts a new trace.
 * No vendor SDK: the header is the whole contract.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

export const TRACEPARENT_HEADER = "traceparent";

const TRACEPARENT = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const ZERO_TRACE = "0".repeat(32);
const ZERO_SPAN = "0".repeat(16);

/** A traceparent we can join: version 00, non-zero ids. Anything else is ignored, never echoed. */
export function parseTraceparent(value: string | null | undefined): { traceId: string; flags: string } | null {
  if (!value) return null;
  const m = TRACEPARENT.exec(value.trim().toLowerCase());
  if (!m || m[1] !== "00" || m[2] === ZERO_TRACE || m[3] === ZERO_SPAN) return null;
  return { traceId: m[2]!, flags: m[4]! };
}

/** A new span: a child of `parent` when it is valid, otherwise the root of a new trace. */
export function childTraceparent(parent?: string | null): string {
  const p = parseTraceparent(parent);
  const traceId = p?.traceId ?? randomBytes(16).toString("hex");
  const spanId = randomBytes(8).toString("hex");
  const configured=Number(process.env.OTEL_TRACES_SAMPLER_ARG??"1");
  const rate=Number.isFinite(configured) && configured>=0 && configured<=1 ? configured : 1;
  const sampled=parseInt(traceId.slice(-13),16) < rate * 2**52;
  return `00-${traceId}-${spanId}-${p?.flags ?? (sampled?"01":"00")}`;
}

const store = new AsyncLocalStorage<string>();

/** Run `fn` as part of the trace `incoming` names (or a new one). */
export function withTraceparent<T>(incoming: string | null | undefined, fn: () => T): T {
  return store.run(childTraceparent(incoming), fn);
}

/** The span the current work runs in, if a caller set one. */
export function currentTraceparent(): string | null {
  return store.getStore() ?? null;
}

/** Headers for one outbound call: a child span of the current work. */
export function traceHeaders(): Record<string, string> {
  return { [TRACEPARENT_HEADER]: childTraceparent(currentTraceparent()) };
}

/** The trace id a traceparent names, for log lines ("-" when it names none). */
export function traceIdOf(traceparent: string | null | undefined): string {
  return parseTraceparent(traceparent)?.traceId ?? "-";
}
