import { z } from "zod";
import { OpError } from "@/lib/op-error";

const text = (n: number) =>
  z
    .string()
    .trim()
    .min(2)
    .max(n)
    .regex(/^[^\p{Cc}\u202a-\u202e\u2066-\u2069]+$/u);
const host = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/);
const key = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]*$/);

// A proposal is data only. No unbounded query text, agent-chosen endpoint,
// operator ID, credentials, markup, follow-up permission or outbound action.
export const specification = z
  .object({
    name: text(80),
    domain: host.optional(),
    industry: text(100).optional(),
    country: z
      .string()
      .regex(/^[a-zA-Z]{2}$/)
      .toUpperCase()
      .optional(),
    accounts: z.number().int().min(1).max(10),
    title: text(100).optional(),
    people: z.number().int().min(0).max(5),
    enrich: z.boolean(),
    cadence: z.enum(["once", "daily", "weekly"]),
    runs: z.number().int().min(1).max(30),
    maxCallMicros: z.number().int().min(1).max(250000),
    maxRunMicros: z.number().int().min(1).max(20_000_000),
  })
  .strict();
export type Spec = z.infer<typeof specification>;
export const proposal = specification.extend({ key }).strict();
export const selection = z.object({ id: z.uuid(), revision: z.number().int().min(0) }).strict();
export const approval = selection
  .extend({ specHash: z.string().regex(/^[a-f0-9]{64}$/), confirmMicros: z.number().int().min(1) })
  .strict();
export const list = z
  .object({
    id: z.uuid().optional(),
    before: z.uuid().optional(),
    take: z.number().int().min(1).max(20).optional(),
    run: z.number().int().min(1).max(30).optional(),
    status: z.enum(["draft", "active", "paused", "complete", "closed"]).optional(),
  })
  .strict();
export const day = 86_400_000;
export const interval = (q: Spec) => (q.cadence === "weekly" ? 7 : 1) * day;
export function bounds(q: Spec) {
  const steps = (q.domain ? 0 : 1) + q.accounts * (1 + (q.people ? 1 : 0) + (q.enrich ? q.people : 0));
  const maxMicros = Math.min(steps * q.maxCallMicros, q.maxRunMicros);
  return { steps, maxMicros, lifetimeMicros: maxMicros * q.runs };
}

export function validate(raw: unknown): Spec {
  const parsed = specification.safeParse(raw);
  if (!parsed.success)
    throw new OpError("Check the target, number of runs and integer amounts in micro-USD.");
  const q = parsed.data;
  if (q.domain ? q.industry || q.country || q.accounts !== 1 : !q.industry)
    throw new OpError("Use one exact domain or an industry with an optional two-letter country.");
  if (q.people ? !q.title : !!q.title || q.enrich)
    throw new OpError(
      "For people, choose a job title and a positive limit. Otherwise turn off profile enrichment.",
    );
  if ((q.cadence === "once") !== (q.runs === 1) || (q.runs - 1) * interval(q) >= 90 * day)
    throw new OpError("Use one run for a single check or schedule repeated runs within 90 days.");
  if (q.maxCallMicros > q.maxRunMicros)
    throw new OpError("The per-call ceiling cannot exceed the run budget.");
  return q;
}

export const proposeDescription =
  "Propose a Treg research plan for human approval. Specify one domain with accounts=1 or an exact industry and optional ISO country. Set people=0 for companies only. Otherwise give the job title and per-company limit, and choose whether to enrich those profiles. Provide explicit micro-USD limits. Use once for 1 run, daily or weekly for repeats. No sends or imports.";
export const listDescription =
  "Read bounded Treg research plans, cycle status and spend. Pass id and optional run number for one result. Follow next with before. Use the assigned project for review tasks. No raw contacts.";
export const pauseDescription =
  "Pause a Treg plan by current id and revision. Prevents new reservations. Already committed requests still need reconciliation. An admin must approve a restart.";
