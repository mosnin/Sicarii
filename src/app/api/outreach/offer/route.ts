import { NextRequest } from "next/server";
import { humanRoute } from "@/lib/outreach/writing-routes";
import { getOffer, saveOffer } from "@/lib/outreach/offer";

// GET /api/outreach/offer - the saved offer, or null.
export async function GET() {
  return humanRoute("GET /api/outreach/offer", "offer-read", 120, async (userId) => ({ offer: await getOffer(userId) }));
}

// POST /api/outreach/offer - save { goal, text, bookingMethod?, bookingUrl? } (human only: settings).
export async function POST(req: NextRequest) {
  return humanRoute("POST /api/outreach/offer", "offer-write", 20, async (userId) => {
    const body = await req.json().catch(() => null);
    return { offer: await saveOffer(userId, body) };
  });
}
