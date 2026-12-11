import { z } from "zod";
import { humanRoute, body, query } from "@/lib/channels/route";
import { GRANT_SOURCES, checkTextConsent, consentHistory, grantConsent, requirePhone, revokeConsent } from "@/lib/channels/consent";
import { OpError } from "@/lib/op-error";

// GET /api/texting/consent?phone=&contactId= - the gate right now plus the
// append-only history for the number.
export async function GET(req: Request) {
  const q = query(req);
  return humanRoute("GET /api/texting/consent", { bucket: "texting-read", limit: 120 }, async (user) => {
    const phone = q.get("phone");
    if (!phone) throw new OpError("phone is required", 400);
    const decision = await checkTextConsent(user.id, phone, { contactId: q.get("contactId") });
    return { ...decision, history: await consentHistory(user.id, decision.phone) };
  });
}

const postSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("grant"), phone: z.string().trim().min(1).max(32), source: z.enum(GRANT_SOURCES), evidence: z.string().trim().min(1).max(4000) }),
  z.object({ action: z.literal("revoke"), phone: z.string().trim().min(1).max(32), evidence: z.string().trim().max(4000).optional() }),
]);

// POST /api/texting/consent - a person records consent (with evidence) or a
// withdrawal. Appends a record; history is never edited.
export async function POST(req: Request) {
  return humanRoute("POST /api/texting/consent", { bucket: "texting-consent", limit: 30 }, async (user) => {
    const b = await body(req, postSchema);
    if (b.action === "grant") return { record: await grantConsent(user.id, b) };
    const phone = await requirePhone(user.id, b.phone);
    return { record: await revokeConsent(user.id, phone, { source: "manual", evidence: b.evidence ?? `Withdrawn by ${user.email ?? "a person"} in the app` }) };
  });
}
