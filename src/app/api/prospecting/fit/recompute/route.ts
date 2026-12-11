import { NextRequest } from "next/server";
import { z } from "zod";
import { prospectingRoute, badRequest } from "@/lib/prospecting/route-utils";
import { recomputeFitMany } from "@/lib/prospecting/fit-score";

const schema = z.object({ entityId: z.string().min(1).max(100).optional(), limit: z.number().int().min(1).max(200).optional() }).optional();

// POST /api/prospecting/fit/recompute {entityId?, limit?} - recompute the
// deterministic fit score for one company, or the most recently updated ones.
export async function POST(req: NextRequest) {
  return prospectingRoute("POST /api/prospecting/fit/recompute", "fit", 10, async (userId) => {
    const parsed = schema.safeParse(await req.json().catch(() => undefined));
    if (!parsed.success) return badRequest(parsed.error.flatten());
    return recomputeFitMany(userId, parsed.data ?? {});
  });
}
