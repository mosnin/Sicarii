import { NextRequest, NextResponse } from "next/server";
import { prospectingRoute } from "@/lib/prospecting/route-utils";
import { cohortCsv, toCohortQuery } from "@/lib/prospecting/cohort";

// GET /api/prospecting/cohort.csv?must=...&exclude=...&range=...&minFit=... -
// the whole cohort (max 5000 companies) as CSV.
export async function GET(req: NextRequest) {
  return prospectingRoute("GET /api/prospecting/cohort.csv", "cohort-csv", 5, async (userId) => {
    const sp = req.nextUrl.searchParams;
    const q = toCohortQuery({ must: sp.getAll("must"), exclude: sp.getAll("exclude"), range: sp.getAll("range"), minFit: sp.get("minFit") });
    const csv = await cohortCsv(userId, q);
    const date = new Date().toISOString().slice(0, 10);
    return new NextResponse(csv, {
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="scalar-cohort-${date}.csv"` },
    });
  });
}
