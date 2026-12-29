import { humanRoute } from "@/lib/outreach/send-routes";
import { liveResponse } from "@/lib/sales/live";

export const maxDuration = 60;
export async function GET(req: Request) {
  const url = process.env.SCALAR_LIVE_POSTGRES_URL;
  if (!url) return new Response(null, { status: 204 });
  return humanRoute("GET sales stream", "sales-stream", 300, async ({ userId }) =>
    liveResponse(userId, url, req.signal),
  );
}
