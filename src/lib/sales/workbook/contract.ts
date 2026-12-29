import { z } from "zod";
import {
  kind,
  cleanLine,
  inputText,
  reference,
  revision,
  requestKey,
  selector,
  viewChange,
} from "../records/contract";
import { numbers } from "./math";

export const scalar = z.enum(["TEXT", "NUMBER", "BOOLEAN", "DATE", "DATETIME", "URL"]);
export type Scalar = z.infer<typeof scalar>;
export const typed = z.strictObject({ type: scalar, value: z.union([inputText, z.boolean()]) });
export type Input = z.infer<typeof typed>;
export const key = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,35}$/)
  .refine((k) => !Object.hasOwn(Object.prototype, k) && k !== "prototype" && k !== "id" && k !== "receipt");
const id = z.uuid().regex(/^[a-f0-9-]+$/);
export const op = z.enum([
  ...numbers,
  "if",
  "coalesce",
  "empty",
  "equal",
  "greater",
  "less",
  "and",
  "or",
  "not",
  "uppercase",
  "lowercase",
  "trim",
  "concat",
  "contains",
  "daysBetween",
]);
export type Op = z.infer<typeof op>;
export const arg = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("ref"), column: key }),
  z.strictObject({ op: z.literal("literal"), ...typed.shape }),
]);
export type Arg = z.infer<typeof arg>;
export const expression = z.strictObject({ op, args: z.array(arg).min(1).max(6) });
export type Expression = z.infer<typeof expression>;
// Operators only accept constants or column references. Named intermediate
// columns share their result across the DAG without a recursive wire schema.
export const attributes = ["employees", "country", "industry", "jobTitle", "workEmail"] as const;
export const enrichment = z.enum(attributes);
export type Attribute = z.infer<typeof enrichment>;
export const attributesByKind = { company: attributes.slice(0, 3), contact: attributes.slice(3) };
const base = { id: key, label: cleanLine(72), target: reference.optional() };
export const column = z.discriminatedUnion("kind", [
  z.strictObject({ ...base, kind: z.literal("input"), valueType: scalar }),
  z.strictObject({ ...base, kind: z.literal("crm"), field: selector }),
  z.strictObject({ ...base, kind: z.literal("formula"), expression }),
  z.strictObject({
    ...base,
    kind: z.literal("enrichment"),
    attribute: enrichment,
    freshForMinutes: z.number().int().min(1).max(360),
    dependsOn: z.array(key).max(6).optional(),
  }),
]);
export type Column = z.infer<typeof column>;
export const maxRows = 50,
  maxColumns = 24;
export const definition = z.strictObject({
  schemaVersion: z.literal(1),
  kind,
  columns: z.array(column).min(1).max(maxColumns),
  // Ceiling for a separate task plan, never an authorization to spend.
  maxCostMicros: z.number().int().min(0).max(12500000),
});
export type Definition = z.infer<typeof definition>;
export const row = z.strictObject({
  id,
  inputs: z
    .array(z.strictObject({ column: key, ...typed.shape }))
    .max(maxColumns)
    .optional(),
  operationId: id.optional(),
});
export type Row = z.infer<typeof row>;
export const rows = z.array(row).min(1).max(maxRows);
export const save = z.strictObject({
  requestKey,
  name: cleanLine(80),
  definition,
  visibility: z.enum(["PRIVATE", "WORKSPACE"]),
  existing: viewChange.optional(),
});
export const archive = z.strictObject({ requestKey, ...viewChange.shape, archived: z.boolean() });
export const list = z.strictObject({
  kind,
  id: id.optional(),
  revision: revision.optional(),
  archived: z.boolean().optional(),
  before: id.optional(),
  take: z.number().int().min(1).max(30).optional(),
});
export const history = z.strictObject({
  id,
  before: revision.optional(),
  take: z.number().int().min(1).max(25).optional(),
});
export const evaluate = z.strictObject({
  reuse: z.boolean().optional(),
  workbook: viewChange.optional(),
  definition: definition.optional(),
  rows,
  columns: z.array(key).min(1).max(maxColumns).optional(),
});
export type Evaluation = z.infer<typeof evaluate>;
export const commit = z.strictObject({
  requestKey,
  workbook: viewChange,
  rows,
  review: z.string().regex(/^[a-f0-9]{64}$/),
  confirmed: z.literal(true),
});
export const runs = z.strictObject({
  id,
  runId: id.optional(),
  before: id.optional(),
  take: z.number().int().min(1).max(25).optional(),
});
export const planLookupsInput = z.strictObject({
  workbook: viewChange,
  projectId: id,
  rows,
  maxCallMicros: z.number().int().min(1).max(250000),
  includeReview: z.boolean().default(true),
});
export type PlanInput = z.infer<typeof planLookupsInput>;
export const queueInput = planLookupsInput.extend({
  requestKey,
  review: commit.shape.review,
  confirmed: z.literal(true),
});
export const capture = z.strictObject({
  requestKey,
  workbook: viewChange,
  rows,
  review: z.string().regex(/^[a-f0-9]{64}$/),
});
