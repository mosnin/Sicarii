import { z } from "zod";
import { humanRoute, body } from "@/lib/channels/route";
import { MAX_WATCHES, WATCH_KINDS, addWatch, listWatches } from "@/lib/channels/mentions";

// GET /api/mentions/watches - watched terms (max 25).
export async function GET() {
  return humanRoute("GET /api/mentions/watches", { bucket: "mentions-read", limit: 120 }, async (user) => ({
    watches: await listWatches(user.id),
    max: MAX_WATCHES,
  }));
}

// POST /api/mentions/watches - { term, kind: brand|competitor|topic }.
export async function POST(req: Request) {
  return humanRoute("POST /api/mentions/watches", { bucket: "mentions-write", limit: 30 }, async (user) => ({
    watch: await addWatch(user.id, await body(req, z.object({ term: z.string().min(1).max(80), kind: z.enum(WATCH_KINDS).optional() }))),
  }));
}
