import { z } from "zod";
import { OpError } from "@/lib/op-error";
import { setupRoute } from "@/lib/sales/setup-route";
import { setupQuery } from "@/lib/ai-sdr";
import { editAiSdrSetup, getAiSdrWorkspace } from "@/lib/ai-sdr-store";

const filters = setupQuery
  .extend({
    previewSources: z
      .string()
      .max(184)
      .transform((v) => v.split(","))
      .optional(),
    previewSenders: z
      .string()
      .max(1183)
      .transform((v) => v.split(","))
      .optional(),
    take: z
      .string()
      .regex(/^([1-9]|1[0-9]|20)$/)
      .transform(Number)
      .optional(),
    archived: z
      .enum(["true", "false"])
      .transform((v) => v === "true")
      .optional(),
  })
  .strict();

export function GET(req: Request) {
  return setupRoute(req, "sdr.read", async (c, raw) => {
    const q = filters.safeParse(raw);
    if (!q.success) throw new OpError("Check setup filters.");
    return { admin: c.admin, ...(await getAiSdrWorkspace(c, q.data)) };
  });
}
function change(req: Request) {
  return setupRoute(req, "sdr.change", (c, raw) => {
    if (
      !raw ||
      typeof raw !== "object" ||
      !("action" in raw) ||
      (raw.action === "create") !== (req.method === "POST")
    )
      throw new OpError("Use POST to create a setup and PATCH for subsequent changes.");
    return editAiSdrSetup(c, raw);
  });
}
export const POST = change;
export const PATCH = change;
