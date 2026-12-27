import { z } from "zod";
import { OpError } from "@/lib/op-error";
import { maxPlanned } from "./distribution";

const id = z
  .string()
  .max(128)
  .regex(/^[a-zA-Z0-9_-]+$/);
const day = z
  .string()
  .regex(/^\d{4}-\d\d-\d\d$/)
  .refine((s) => {
    const d = new Date(s + "T00:00:00.000Z");
    return Number.isFinite(+d) && d.getUTCFullYear() >= 1970 && d.toISOString().startsWith(s + "T");
  });
export const maxSends = 100_000;
const ms = 86_400_000;
const prospect = z
  .object({
    planned: z
      .number()
      .int()
      .min(1)
      .max(maxPlanned)
      .describe("Eligible first sends with the same unit, audience, sender policy and follow-up."),
    goal: z
      .number()
      .int()
      .positive()
      .max(maxPlanned)
      .describe("Minimum outcomes wanted within the same horizon."),
    comparable: z
      .literal(true)
      .describe("Confirm real, comparable traffic without tests, known overlap or a change of policy."),
  })
  .strict();
export const input = z
  .object({
    campaignId: id,
    mailboxId: id.optional(),
    from: day.describe("First send date in UTC, inclusive."),
    through: day.describe("Last send date in UTC, inclusive. Up to 366 days."),
    horizonDays: z.number().int().min(1).max(90).default(14),
    unit: z.enum(["recipient", "company"]).default("recipient"),
    endpoint: z.enum(["reply", "interested", "optOut"]).default("reply"),
    scenario: prospect.optional(),
    detail: z.boolean().default(false).describe("Include a breakdown by send week and evidence checks."),
  })
  .strict();
export type Request = z.infer<typeof input>;
export type Query = ReturnType<typeof parse>;
export function parse(raw: unknown) {
  const parsed = input.safeParse(raw);
  if (!parsed.success) {
    const key = parsed.error.issues[0].path[0];
    throw new OpError(
      key ? "Check " + String(key) + " in this outcome request." : "Use the campaign outcome fields only.",
    );
  }
  const { from, through, scenario, ...q } = parsed.data;
  const start = new Date(from + "T00:00:00Z");
  const stop = new Date(Date.parse(through + "T00:00:00Z") + ms);
  if (!(stop > start) || +stop - +start > 366 * ms || !Number.isFinite(+stop) || stop.getUTCFullYear() > 9999)
    throw new OpError("Choose 1 to 366 consecutive UTC dates.");
  if (scenario && scenario.goal > scenario.planned)
    throw new OpError("Use a goal no larger than your eligible audience.");
  return { ...q, from, through, start, stop, scenario };
}
export const description =
  "First campaign sends only. Count exact replies, interest or opt-outs once per recipient or company, with missing evidence bounds. A scenario projects an eligible, comparable plan only. Never sends or grants permission.";
