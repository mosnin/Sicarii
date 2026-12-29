import { NextRequest } from "next/server";
import { humanRoute } from "@/lib/outreach/send-routes";
import { checkDomain } from "@/lib/outreach/deliverability";
import { OpError } from "@/lib/op-error";

// GET /api/outreach/deliverability?domain=example.com - READY / NOT READY with reasons.
export async function GET(req: NextRequest) {
  return humanRoute("GET /api/outreach/deliverability", "deliverability", 10, async ({ userId }) => {
    const domain = req.nextUrl.searchParams.get("domain");
    if (!domain) throw new OpError("domain is required", 400);
    return { report: await checkDomain(userId, domain) };
  });
}
