import { NextRequest } from "next/server";
import { z } from "zod";
import { prospectingRoute, badRequest } from "@/lib/prospecting/route-utils";
import { saveCohortAsSegment, toCohortQuery } from "@/lib/prospecting/cohort";

const codes = z.array(z.string().trim().min(2).max(60)).max(30).optional();
const schema = z.object({
  name: z.string().trim().min(1).max(200),
  goal: z.string().trim().max(2000).optional(),
  must: codes,
  exclude: codes,
  range: codes,
  minFit: z.number().min(0).max(100).optional(),
});

// POST /api/prospecting/cohort/segment {name, goal?, must?, exclude?, range?, minFit?}
// Save the cohort's contacts as a Segment.
export async function POST(req: NextRequest) {
  return prospectingRoute("POST /api/prospecting/cohort/segment", "cohort-segment", 10, async (userId) => {
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error.flatten());
    const { name, goal, ...filters } = parsed.data;
    return saveCohortAsSegment(userId, toCohortQuery(filters), { name, goal });
  });
}
