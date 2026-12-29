import { NextRequest } from "next/server";
import { prospectingRoute, badRequest } from "@/lib/prospecting/route-utils";
import { complianceVerdict } from "@/lib/prospecting/compliance";

// GET /api/prospecting/compliance?contactId=...&refresh=1 - may we cold email
// this contact from our sender country? Guidance, not legal advice.
export async function GET(req: NextRequest) {
  return prospectingRoute("GET /api/prospecting/compliance", "compliance", 120, async (userId) => {
    const contactId = req.nextUrl.searchParams.get("contactId")?.trim();
    if (!contactId) return badRequest({ contactId: "required" });
    return complianceVerdict(userId, contactId, { refresh: req.nextUrl.searchParams.get("refresh") === "1" });
  });
}
