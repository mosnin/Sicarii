import { NextRequest } from "next/server";
import { campaignRoute } from "@/lib/outreach/campaign-routes";
import { listEnrollments } from "@/lib/outreach/campaign-operations";

const STATUSES = ["ACTIVE", "COMPLETED", "STOPPED"] as const;

// GET /api/outreach/campaigns/[id]/enrollments?status=ACTIVE&limit=100 - who is in the campaign and where.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = req.nextUrl.searchParams.get("status");
  const status = STATUSES.find((x) => x === s);
  const limit = Number(req.nextUrl.searchParams.get("limit") ?? "100") || 100;
  return campaignRoute(req, "read", async (c) => ({
    enrollments: await listEnrollments(c.userId, id, { status, limit }),
  }));
}
