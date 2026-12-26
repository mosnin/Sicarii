import { NextRequest } from "next/server";
import { z } from "zod";
import { prospectingRoute, badRequest } from "@/lib/prospecting/route-utils";
import { findTeam } from "@/lib/prospecting/people";

const schema = z.object({ titles: z.array(z.string().trim().min(2).max(60)).max(30).optional() }).optional();

// POST /api/prospecting/entities/[id]/people {titles?} - read the company's
// own team/about pages, learn its address format and add up to two decision
// makers as contacts. Free.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return prospectingRoute("POST /api/prospecting/entities/[id]/people", "people", 10, async (userId) => {
    const { id } = await params;
    const parsed = schema.safeParse(await req.json().catch(() => undefined));
    if (!parsed.success) return badRequest(parsed.error.flatten());
    return findTeam(userId, id, { titles: parsed.data?.titles });
  });
}
