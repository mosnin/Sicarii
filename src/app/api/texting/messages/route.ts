import { z } from "zod";
import { humanRoute, body, query, intParam } from "@/lib/channels/route";
import { draftText, listTexts } from "@/lib/channels/texting";
import { requirePhone } from "@/lib/channels/consent";

// GET /api/texting/messages?phone=&contactId=&status=&limit= - texts, newest first.
export async function GET(req: Request) {
  const q = query(req);
  return humanRoute("GET /api/texting/messages", { bucket: "texting-read", limit: 120 }, async (user) => {
    const phone = q.get("phone");
    return {
      texts: await listTexts(user.id, {
        phone: phone ? await requirePhone(user.id, phone) : undefined,
        contactId: q.get("contactId") || undefined,
        status: q.get("status") || undefined,
        limit: intParam(q.get("limit")),
      }),
    };
  });
}

const draftSchema = z
  .object({ phone: z.string().trim().max(32).optional(), contactId: z.string().optional(), body: z.string().min(1).max(1600) })
  .refine((v) => v.phone || v.contactId, { message: "phone or contactId is required" });

// POST /api/texting/messages - write a draft (consent checked now, again at send).
export async function POST(req: Request) {
  return humanRoute("POST /api/texting/messages", { bucket: "texting-draft", limit: 30 }, async (user) => ({
    text: await draftText(user.id, await body(req, draftSchema)),
  }));
}
