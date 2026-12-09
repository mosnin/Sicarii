export const maxDuration = 60;
import { humanRoute } from "@/lib/outreach/writing-routes";
import { suggestOffers } from "@/lib/outreach/offer";

// POST /api/outreach/offer/suggest - four offer options from productContext (charges credits).
export async function POST() {
  return humanRoute("POST /api/outreach/offer/suggest", "offer-suggest", 6, async (userId) => ({
    offers: await suggestOffers(userId),
  }));
}
