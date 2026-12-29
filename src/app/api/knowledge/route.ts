import { z } from "zod";
import { OpError } from "@/lib/op-error";
import { getKnowledgeSnapshot, saveKnowledgeSnapshot } from "@/lib/knowledge-store";
import { setupRoute } from "@/lib/sales/setup-route";

const filters = z
  .object({
    before: z
      .string()
      .regex(/^[1-9][0-9]{0,9}$/)
      .transform(Number)
      .pipe(z.number().int().max(2147483647))
      .optional(),
    sourceBefore: z.uuid().optional(),
  })
  .strict();
export function GET(req: Request) {
  return setupRoute(req, "knowledge.read", async (c, raw) => {
    const query = filters.safeParse(raw);
    if (!query.success) throw new OpError("Check the knowledge page filters.");
    return { admin: c.admin, ...(await getKnowledgeSnapshot(c, query.data.before, query.data.sourceBefore)) };
  });
}
export function PATCH(req: Request) {
  return setupRoute(req, "knowledge.change", saveKnowledgeSnapshot);
}
