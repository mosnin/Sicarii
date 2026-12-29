import * as z from "zod/mini";
import {
  ERRORS,
  MAIL_KEYS,
  MAIL_RUNS,
  OPERATIONS,
  TRACE_BATCH,
  validCounters,
} from "../../src/lib/admetos/span-wire";

const literal = <K extends string, T extends string>(key: K, value: T) =>
  z.strictObject({
    key: z.literal(key),
    value: z.strictObject({ stringValue: z.literal(value) }),
  });
const app = literal("admetos.app", "scalar");
const status = z.strictObject({
  key: z.literal("http.response.status_code"),
  value: z.strictObject({ intValue: z.string().check(z.regex(/^[1-5]\d\d$/)) }),
});
const counter = z.strictObject({
  key: z.enum(MAIL_KEYS),
  value: z.strictObject({ intValue: z.string().check(z.regex(/^(?:0|[1-9]\d{0,6})$/)) }),
});
const runs = new Set<string>(MAIL_RUNS);
const failure = z.strictObject({
  key: z.literal("error.type"),
  value: z.strictObject({ stringValue: z.enum(ERRORS) }),
});
const id = z.string().check(z.regex(/^(?!0{16}$)[0-9a-f]{16}$/));
const nanos = z.string().check(z.regex(/^[1-9][0-9]{18}$/));
const span = z.strictObject({
  traceId: z.string().check(z.regex(/^(?!0{32}$)[0-9a-f]{32}$/)),
  spanId: id,
  parentSpanId: z.optional(id),
  name: z.string().check(
    z.maxLength(128),
    z.refine((v: string) => OPERATIONS.has(v)),
  ),
  kind: z.int().check(z.minimum(1), z.maximum(5)),
  startTimeUnixNano: nanos,
  endTimeUnixNano: nanos,
  attributes: z
    .array(z.union([app, status, failure, counter]))
    .check(z.minLength(1), z.maxLength(3 + MAIL_KEYS.length)),
  status: z.strictObject({ code: z.union([z.literal(1), z.literal(2)]) }),
});
const schema = z.strictObject({
  resourceSpans: z.tuple([
    z.strictObject({
      resource: z.strictObject({
        attributes: z.tuple([literal("service.name", "scalar"), literal("service.namespace", "admetos")]),
      }),
      scopeSpans: z.tuple([
        z.strictObject({
          scope: z.strictObject({ name: z.literal("scalar.sales") }),
          spans: z.array(span).check(z.minLength(1), z.maxLength(TRACE_BATCH)),
        }),
      ]),
    }),
  ]),
});

export type Point = { indexes: string[]; blobs: string[]; doubles: number[] };

// Validate the whole batch before writing even the first point. The wire
// format is a narrow subset of OTLP. No arbitrary labels or event payloads.
export function parse(input: unknown, stage: "preview" | "live", now = Date.now()): Point[] | null {
  const result = schema.safeParse(input, { jitless: true });
  if (!result.success) return null;
  const seen = new Set<string>();
  const points: Point[] = [];
  for (const row of result.data.resourceSpans[0].scopeSpans[0].spans) {
    const key = row.traceId + row.spanId;
    if (seen.has(key) || row.spanId === row.parentSpanId) return null;
    seen.add(key);
    const start = BigInt(row.startTimeUnixNano);
    const end = BigInt(row.endTimeUnixNano);
    const time = Number(end / BigInt(1_000_000));
    const elapsed = Number(end - start) / 1_000_000;
    if (elapsed < 0 || elapsed > 3600000 || time < now - 900000 || time > now + 60000) return null;
    let error: string = "";
    let code = 0;
    let scalar = false;
    const counters = new Map<string, number>();
    for (const field of row.attributes) {
      if (field.key === "admetos.app") {
        if (scalar) return null;
        scalar = true;
      } else if (field.key === "http.response.status_code") {
        if (code) return null;
        code = Number(field.value.intValue);
      } else if (field.key === "error.type") {
        if (error) return null;
        error = field.value.stringValue;
      } else {
        if (!runs.has(row.name) || counters.has(field.key)) return null;
        counters.set(field.key, Number(field.value.intValue));
      }
    }
    if (!scalar || ((!!error || code >= 400) && row.status.code === 1)) return null;
    const extra = counters.size ? MAIL_KEYS.map((name) => counters.get(name) ?? -1) : [];
    if (
      extra.length &&
      (!validCounters(extra) || code || row.kind !== 1 || (extra[3] > 0 && row.status.code !== 2))
    )
      return null;
    points.push({
      indexes: [stage + "." + row.name],
      blobs: [
        stage,
        row.name,
        row.status.code === 1 ? "ok" : "error",
        error,
        row.traceId,
        row.spanId,
        row.parentSpanId ?? "",
      ],
      doubles: [elapsed, code, row.kind, time, ...extra],
    });
  }
  return points;
}
