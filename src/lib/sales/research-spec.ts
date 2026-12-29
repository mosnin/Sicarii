import { z } from "zod";
import { OpError } from "@/lib/op-error";

// A plan is a request for evidence, never an authorization to spend.
// Keep the priced target explicit in both enqueue and tool approval.
export const researchSpec = z
  .object({
    mode: z.enum(["company", "people", "workbookCompany", "workbookProfile", "workbookEmail"]),
    domain: z
      .string()
      .trim()
      .toLowerCase()
      .max(253)
      .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/),
    title: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[^\p{Cc}\u202a-\u202e\u2066-\u2069]+$/u)
      .optional(),
    limit: z.number().int().min(1).max(20).optional(),
    maxCostMicros: z.number().int().min(1).max(250000),
  })
  .strict();
export type Check = z.infer<typeof researchSpec>;
export const runResearch = z
  .object({
    projectId: z.uuid(),
    taskId: z.uuid(),
    revision: z.number().int().min(1).max(2147483646),
    check: researchSpec,
  })
  .strict();
export type ResearchJob = z.infer<typeof runResearch>;

export function checkSpec(raw: unknown): Check {
  const r = researchSpec.safeParse(raw);
  if (
    !r.success ||
    (r.data.mode !== "people" && (r.data.limit !== undefined || r.data.title !== undefined)) ||
    (r.data.mode === "people" && !r.data.limit)
  )
    throw new OpError(
      "Use an exact domain for a company. For people, include a result limit and optional job title.",
    );
  return r.data;
}

// PostgreSQL JSONB key order is immaterial. Compare every typed field.
export function sameCheck(current: unknown, wanted: Check | undefined) {
  if (current == null || wanted == null) return current == null && wanted == null;
  const saved = checkSpec(current);
  return (
    saved.mode === wanted.mode &&
    saved.domain === wanted.domain &&
    saved.title === wanted.title &&
    saved.limit === wanted.limit &&
    saved.maxCostMicros === wanted.maxCostMicros
  );
}
export const workbookCheck = (check: Check) => check.mode.startsWith("workbook");
export const routeFor = (check: Check) => {
  switch (check.mode) {
    case "company":
    case "workbookCompany":
      return "treg.companies.enrich";
    case "workbookProfile":
      return "treg.people.enrich";
    case "workbookEmail":
      return "treg.people.email.find";
    case "people":
      return "treg.people.search";
  }
};
export const description =
  "Run one paid Treg research lease, up to check.maxCostMicros. Copy check exactly from the task. Verified matches release dependents. Holds require review. Never sends or saves contacts.";
