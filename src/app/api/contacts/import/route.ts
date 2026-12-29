import { NextRequest } from "next/server";
import { z } from "zod";
import { prospectingRoute, badRequest } from "@/lib/prospecting/route-utils";
import { importContacts } from "@/lib/prospecting/import";
import { MAX_IMPORT_ROWS } from "@/lib/prospecting/csv-parse";

const MAX_BODY = 5 * 1024 * 1024;
const cell = z.string().max(1000).optional();
const jsonSchema = z.object({
  rows: z
    .array(z.object({ name: cell, email: cell, company: cell, title: cell, website: cell, linkedin: cell, phone: cell }))
    .max(MAX_IMPORT_ROWS),
  verify: z.boolean().optional(),
});

// POST /api/contacts/import - a text/csv body (add ?verify=1 to verify), or
// JSON {rows: [{name,email,company,title,website,linkedin,phone}], verify?}.
// Dedupes by email, links companies by domain, skips suppressed addresses,
// never sends anything. Returns {created, updated, skipped, suppressed, errors[]}.
export async function POST(req: NextRequest) {
  return prospectingRoute("POST /api/contacts/import", "import", 5, async (userId) => {
    const length = Number(req.headers.get("content-length") ?? 0);
    if (length > MAX_BODY) return badRequest({ size: length }, "File too large (max 5 MB)");
    const type = req.headers.get("content-type") ?? "";
    if (type.includes("text/csv") || type.includes("text/plain")) {
      const csv = await req.text();
      if (csv.length > MAX_BODY) return badRequest({ size: csv.length }, "File too large (max 5 MB)");
      return importContacts(userId, { csv, verify: req.nextUrl.searchParams.get("verify") === "1" });
    }
    const parsed = jsonSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return badRequest(parsed.error.flatten());
    return importContacts(userId, { rows: parsed.data.rows, verify: parsed.data.verify });
  });
}
