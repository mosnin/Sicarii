import { z } from "zod";

// Shared by the human editor, record readers and agent operations. Only the
// server binds a request to its workspace, actor, clock and provenance.
export const kinds = ["contact", "company"] as const;
export const valueTypes = ["TEXT", "NUMBER", "BOOLEAN", "DATE", "DATETIME", "URL", "SINGLE_SELECT"] as const;
export const kind = z.enum(kinds);
export const valueType = z.enum(valueTypes);
export type Kind = z.infer<typeof kind>;
export type ValueType = z.infer<typeof valueType>;
export const titles: Record<ValueType, string> = {
  TEXT: "Text",
  NUMBER: "Number",
  BOOLEAN: "Yes or no",
  DATE: "Date",
  DATETIME: "Date and time",
  URL: "URL",
  SINGLE_SELECT: "Single select",
};
export const coreTypes = {
  name: "TEXT",
  email: "TEXT",
  company: "TEXT",
  title: "TEXT",
  phone: "TEXT",
  location: "TEXT",
  domain: "TEXT",
  industry: "TEXT",
  status: "TEXT",
  source: "TEXT",
  fitScore: "NUMBER",
  lastContactedAt: "DATETIME",
  createdAt: "DATETIME",
  updatedAt: "DATETIME",
} as const;
export type Core = keyof typeof coreTypes;
export const coreLabels: Record<Core, string> = {
  name: "Name",
  email: "Work email",
  company: "Company",
  title: "Job title",
  phone: "Phone",
  location: "Location",
  domain: "Domain",
  industry: "Industry",
  status: "Status",
  source: "Source",
  fitScore: "Fit score",
  lastContactedAt: "Last contacted",
  createdAt: "Created",
  updatedAt: "Updated",
};
export const coreColumns: Record<Kind, Core[]> = {
  contact: [
    "name",
    "company",
    "title",
    "email",
    "status",
    "phone",
    "location",
    "source",
    "lastContactedAt",
    "createdAt",
    "updatedAt",
  ],
  company: [
    "name",
    "domain",
    "industry",
    "status",
    "fitScore",
    "phone",
    "location",
    "source",
    "createdAt",
    "updatedAt",
  ],
};
export const perPage = 50;
export const maxFields = 100;
export const maxChanges = 500;
export const maxRefs = 8;
export const pageLimit = 100;
export const cleanLine = (limit: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(limit)
    .regex(/^[^\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]+$/u);
export const inputText = z
  .string()
  .max(2000)
  .regex(/^[^\p{Cs}\u202a-\u202e\u2066-\u2069]*$/u)
  .refine((v) => !/[\p{Cc}]/u.test(v.replace(/[\t\n\r]/g, "")));
const id = z.uuid().regex(/^[a-f0-9-]+$/);
export const requestKey = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]*$/);
export const revision = z.number().int().min(1).max(2147483646);
const version = z.literal(1);
const opt = z.strictObject({
  id,
  label: cleanLine(60),
  rank: z.number().int().min(0).max(49),
  archived: z.boolean(),
});
const meta = {
  label: cleanLine(72),
  description: cleanLine(360).nullable(),
  options: z.array(opt).max(50),
};
const shape = {
  recordKind: kind,
  key: z.string().regex(/^[a-z][a-z0-9_]{0,47}$/),
  valueType,
};
export const snapshot = z.strictObject({
  schemaVersion: version,
  fieldId: id,
  revision,
  actorId: cleanLine(160),
  createdAt: z.iso.datetime(),
  ...shape,
  ...meta,
  archived: z.boolean(),
});
export type Snapshot = z.infer<typeof snapshot>;
export type Option = z.infer<typeof opt>;
export const define = z.strictObject({ schemaVersion: version, requestKey, ...shape, ...meta });
export const reference = z.strictObject({ fieldId: id, definitionRevision: revision });
export type Ref = z.infer<typeof reference>;
export const revise = z.strictObject({ schemaVersion: version, requestKey, ...reference.shape, ...meta });
export const archive = z.strictObject({
  schemaVersion: version,
  requestKey,
  ...reference.shape,
  archived: z.boolean(),
});
export const record = z.strictObject({ kind, id });
export const history = z.strictObject({
  fieldId: id,
  record,
  before: revision.optional(),
  take: z.number().int().min(1).max(40).optional(),
});
export const fieldList = z.strictObject({
  kind,
  archived: z.boolean().optional(),
  ids: z.array(id).min(1).max(20).optional(),
  before: id.optional(),
  take: z.number().int().min(1).max(maxFields).optional(),
});
export const fieldLog = z.strictObject({ fieldId: id, before: revision.optional() });

export const typed = z.strictObject({ type: valueType, value: z.union([inputText, z.boolean()]) });
export type Typed = z.infer<typeof typed>;
export const operation = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("SET"), value: typed }),
  z.strictObject({ kind: z.literal("CLEAR") }),
]);
export const change = z.strictObject({
  field: reference,
  record,
  expectedValueRevision: z.number().int().min(0).max(2147483646),
  operation,
});
export const saveCells = z.strictObject({
  schemaVersion: version,
  requestKey,
  changes: z.array(change).min(1).max(50),
});
export type Change = z.infer<typeof change>;

const core = z.enum(Object.keys(coreTypes) as [Core, ...Core[]]);
const custom = z.strictObject({ kind: z.literal("custom"), ...reference.shape });
export const selector = z.discriminatedUnion("kind", [
  custom,
  z.strictObject({ kind: z.literal("core"), field: core }),
]);
export type Selector = z.infer<typeof selector>;
export const column = z.union([core, custom]);
export type Column = z.infer<typeof column>;
export const operators = [
  "eq",
  "neq",
  "contains",
  "starts",
  "lt",
  "lte",
  "gt",
  "gte",
  "empty",
  "present",
] as const;
export type Operator = (typeof operators)[number];
const filter = z.strictObject({ field: selector, op: z.enum(operators), value: inputText.optional() });
export type Filter = z.infer<typeof filter>;
export const sortSchema = z.strictObject({ field: selector, direction: z.enum(["asc", "desc"]) });
export const definition = z.strictObject({
  schemaVersion: z.literal(2),
  kind,
  search: cleanLine(120).optional(),
  tags: z.array(cleanLine(80)).min(1).max(8).optional(),
  logic: z.enum(["all", "any"]).optional(),
  filters: z.array(filter).max(10).optional(),
  sort: sortSchema.optional(),
});
export const presentation = z.strictObject({
  schemaVersion: z.literal(2),
  columns: z.array(column).min(1).max(12),
  density: z.enum(["compact", "comfortable"]),
});
export const content = z.strictObject({
  schemaVersion: z.literal(2),
  name: cleanLine(80),
  visibility: z.enum(["PRIVATE", "WORKSPACE"]),
  definition,
  presentation,
});
export const viewChange = z.strictObject({ id, revision });
export const saveView = content.extend({ requestKey, existing: viewChange.optional() });
export const removeView = z.strictObject({ requestKey, id, revision });
export const viewList = z.strictObject({
  kind,
  id: id.optional(),
  before: id.optional(),
  take: z.number().int().min(1).max(50).optional(),
});
export const recordQuery = z.strictObject({
  query: definition.optional(),
  columns: presentation.shape.columns.optional(),
  view: viewChange.optional(),
  ids: z.array(id).min(1).max(100).optional(),
  take: z.number().int().min(1).max(pageLimit).optional(),
  cursor: z
    .string()
    .max(110)
    .regex(/^v2\.[a-f0-9-]{36}\.[a-f0-9]{64}$/)
    .optional(),
});
export type Definition = z.infer<typeof definition>;
export type Presentation = z.infer<typeof presentation>;
export type Content = z.infer<typeof content>;
export type RecordQuery = z.infer<typeof recordQuery>;
export type CatalogItem = Pick<
  Snapshot,
  | "fieldId"
  | "revision"
  | "recordKind"
  | "key"
  | "label"
  | "description"
  | "valueType"
  | "options"
  | "archived"
>;

export function selectorOf(column: Column): Selector {
  return typeof column === "string" ? { kind: "core", field: column } : column;
}
export function keyOf(s: Selector) {
  return s.kind === "core" ? s.field : s.fieldId;
}
export function defaultColumns(k: Kind): Column[] {
  return coreColumns[k].slice(0, 5);
}
export function supported(type: ValueType): Operator[] {
  const ops: Operator[] = ["eq", "neq", "empty", "present"];
  if (type === "TEXT" || type === "URL") ops.push("contains", "starts");
  if (type === "DATE" || type === "DATETIME" || type === "NUMBER") ops.push("lt", "lte", "gt", "gte");
  return ops;
}

export const projection = z.strictObject({
  records: z.array(record).min(1).max(50),
  fields: z.array(reference).min(1).max(maxRefs),
});
export const singleChange = change.extend({ schemaVersion: version, requestKey });
