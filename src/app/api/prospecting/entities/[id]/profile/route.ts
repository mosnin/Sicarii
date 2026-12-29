import { NextRequest } from "next/server";
import { z } from "zod";
import { prospectingRoute, badRequest } from "@/lib/prospecting/route-utils";
import { profileEntity } from "@/lib/prospecting/profile";

const schema = z
  .object({ force: z.boolean().optional(), hiringTitles: z.array(z.string().trim().min(2).max(60)).max(30).optional() })
  .optional();

// POST /api/prospecting/entities/[id]/profile {force?, hiringTitles?} - the
// free website profile; records only the signals this tenant confirmed.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return prospectingRoute("POST /api/prospecting/entities/[id]/profile", "profile", 10, async (userId) => {
    const { id } = await params;
    const parsed = schema.safeParse(await req.json().catch(() => undefined));
    if (!parsed.success) return badRequest(parsed.error.flatten());
    return profileEntity(userId, id, parsed.data ?? {});
  });
}
