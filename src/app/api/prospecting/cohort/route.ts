import { NextRequest } from "next/server";
import { prospectingRoute } from "@/lib/prospecting/route-utils";
import { buildCohort, toCohortQuery } from "@/lib/prospecting/cohort";

// GET /api/prospecting/cohort?must=A,B&exclude=C&range=SERP_RANK:11:30&minFit=50&page=1&pageSize=50
// Companies by the signals they carry now (newest observation per code).
export async function GET(req: NextRequest) {
  return prospectingRoute("GET /api/prospecting/cohort", "cohort", 60, (userId) => {
    const sp = req.nextUrl.searchParams;
    const q = toCohortQuery({
      must: sp.getAll("must"),
      exclude: sp.getAll("exclude"),
      range: sp.getAll("range"),
      minFit: sp.get("minFit"),
      page: sp.get("page"),
      pageSize: sp.get("pageSize"),
    });
    return buildCohort(userId, q);
  });
}
