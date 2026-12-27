import { z } from "zod";
import type { OutboundStatus } from "@/generated/prisma/client";

export const views = [
  "open",
  "waiting",
  "held",
  "scheduled",
  "failed",
  "today",
  "sent",
  "history",
  "closed",
] as const;
export type View = (typeof views)[number];
export const states: Record<View, OutboundStatus[]> = {
  open: ["PENDING_APPROVAL", "APPROVED", "HELD", "SENDING", "FAILED", "MAYBE_SENT"],
  waiting: ["PENDING_APPROVAL"],
  held: ["HELD"],
  scheduled: ["APPROVED", "SENDING"],
  failed: ["FAILED", "MAYBE_SENT"],
  today: ["SENT"],
  sent: ["SENT"],
  history: ["SENT"],
  closed: ["CANCELLED", "REJECTED"],
};

const ref = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9_-]+$/);
export const pageQuery = z
  .object({
    view: z.enum(views).optional(),
    search: z.string().trim().max(120).optional(),
    focus: ref.optional(),
    cursor: z
      .string()
      .min(8)
      .max(512)
      .regex(/^[a-zA-Z0-9_-]+$/)
      .optional(),
    limit: z.number().int().min(1).max(50).optional(),
  })
  .strict();
export type PageQuery = z.infer<typeof pageQuery>;
export const cursorSchema = z.tuple([z.string(), z.iso.datetime(), ref]);
