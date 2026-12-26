import { prospectingRoute } from "@/lib/prospecting/route-utils";
import { getSignalsOverview } from "@/lib/prospecting/signal-store";

// GET /api/prospecting/signals - the catalog, what this tenant confirmed, and
// how many companies carry each signal now.
export async function GET() {
  return prospectingRoute("GET /api/prospecting/signals", "signals", 60, (userId) => getSignalsOverview(userId));
}
