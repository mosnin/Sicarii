export const maxDuration = 60;
import { NextRequest } from "next/server";
import { z } from "zod";
import { humanRoute, parseBody } from "@/lib/outreach/writing-routes";
import { trainFromWebsite } from "@/lib/outreach/trainer";

const schema = z.object({ url: z.string().trim().min(3).max(500) });

// POST /api/outreach/train - read the user's website and rewrite productContext from it
// (human session only: it overwrites settings; charges credits).
export async function POST(req: NextRequest) {
  return humanRoute("POST /api/outreach/train", "outreach-train", 3, async (userId) => {
    const { url } = await parseBody(req, schema);
    return trainFromWebsite(userId, url);
  });
}
