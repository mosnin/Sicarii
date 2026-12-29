import { prospectingRoute } from "@/lib/prospecting/route-utils";
import { backfillEmailStatus } from "@/lib/prospecting/email-status";

// POST /api/prospecting/verify/backfill - one-off: derive emailStatus for
// contacts that have none from existing Bouncer provenance. Free.
export async function POST() {
  return prospectingRoute("POST /api/prospecting/verify/backfill", "verify-backfill", 3, (userId) => backfillEmailStatus(userId));
}
