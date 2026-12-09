import { NextRequest } from "next/server";
import { z } from "zod";
import { prospectingRoute, badRequest } from "@/lib/prospecting/route-utils";
import { estimateDiscovery } from "@/lib/prospecting/estimate";

const schema = z.object({
  kind: z.enum(["find_companies", "maps_leads", "swarm"]).default("find_companies"),
  count: z.coerce.number().int().min(1).max(25).optional(),
  angles: z.coerce.number().int().min(1).max(12).optional(),
  contactsPerCompany: z.coerce.number().int().min(0).max(2).optional(),
  enrich: z.array(z.enum(["email", "phone", "linkedin"])).optional(),
  verify: z.boolean().optional(),
});

// GET /api/prospecting/estimate?kind=swarm&count=10&angles=6&contactsPerCompany=1&enrich=email&verify=1
// Worst-case credit cost of a discovery request. Spends nothing.
export async function GET(req: NextRequest) {
  return prospectingRoute("GET /api/prospecting/estimate", "estimate", 120, async (userId) => {
    const sp = req.nextUrl.searchParams;
    const parsed = schema.safeParse({
      kind: sp.get("kind") ?? undefined,
      count: sp.get("count") ?? undefined,
      angles: sp.get("angles") ?? undefined,
      contactsPerCompany: sp.get("contactsPerCompany") ?? undefined,
      enrich: sp.getAll("enrich").flatMap((s) => s.split(",")).filter(Boolean),
      verify: sp.get("verify") === "1" || sp.get("verify") === "true",
    });
    if (!parsed.success) return badRequest(parsed.error.flatten());
    return estimateDiscovery(userId, parsed.data);
  });
}
