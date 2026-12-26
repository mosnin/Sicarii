import { NextRequest } from "next/server";
import { humanRoute } from "@/lib/outreach/writing-routes";
import { listEnrollments } from "@/lib/outreach/campaign-operations";

const STATUSES = ["ACTIVE", "COMPLETED", "STOPPED"] as const;

// GET /api/outreach/campaigns/[id]/enrollments?status=ACTIVE&limit=100 - who is in the campaign and where.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = req.nextUrl.searchParams.get("status");
  const status = STATUSES.find((x) => x === s);
  const limit = Number(req.nextUrl.searchParams.get("limit") ?? "100") || 100;
  return humanRoute("GET /api/outreach/campaigns/[id]/enrollments", "campaigns-read", 120, async (userId) => ({
    enrollments: await listEnrollments(userId, id, { status, limit }),
  }));
}
