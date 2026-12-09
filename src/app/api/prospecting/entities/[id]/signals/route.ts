import { prospectingRoute } from "@/lib/prospecting/route-utils";
import { getEntitySignals } from "@/lib/prospecting/signal-store";

// GET /api/prospecting/entities/[id]/signals - the signals a company carries now.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  return prospectingRoute("GET /api/prospecting/entities/[id]/signals", "entity-signals", 120, async (userId) => {
    const { id } = await params;
    return getEntitySignals(userId, id);
  });
}
