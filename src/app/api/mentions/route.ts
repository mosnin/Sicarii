import { humanRoute, query, intParam } from "@/lib/channels/route";
import { activeSources, listMentions } from "@/lib/channels/mentions";

// GET /api/mentions?status=&watchId=&source=&limit= - found mentions, newest first.
export async function GET(req: Request) {
  const q = query(req);
  return humanRoute("GET /api/mentions", { bucket: "mentions-read", limit: 120 }, async (user) => ({
    mentions: await listMentions(user.id, {
      status: q.get("status") || undefined,
      watchId: q.get("watchId") || undefined,
      source: q.get("source") || undefined,
      limit: intParam(q.get("limit")),
    }),
    sources: activeSources(),
  }));
}
