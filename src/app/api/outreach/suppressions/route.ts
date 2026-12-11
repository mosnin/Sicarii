import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedUser } from "@/lib/auth-utils";
import { checkRateLimit, refusal } from "@/lib/rate-limit";
import { OpError } from "@/lib/op-error";
import { addSuppression, importSuppressionsCsv, listSuppressions, undoSuppression } from "@/lib/outreach/suppression-operations";

const KINDS = ["EMAIL", "DOMAIN", "PHONE"] as const;
const MAX_CSV_BYTES = 2_000_000;

function errorResponse(e: unknown, where: string) {
  if (e instanceof NextResponse) return e;
  if (e instanceof OpError) return NextResponse.json({ error: e.message }, { status: e.status });
  console.error(where, e);
  return NextResponse.json({ error: "Request failed" }, { status: 500 });
}

// GET /api/outreach/suppressions?q=&kind=EMAIL|DOMAIN|PHONE&includeUndone=1&limit=100
// Returns { suppressions: [{ id, kind, value, reason, rule, matched, sourceMessageId, undoneAt, createdAt }] }.
export async function GET(req: NextRequest) {
  try {
    const user = await getAuthenticatedUser();
    const rate = await checkRateLimit(`outreach-suppressions:${user.id}`, 120, 60_000);
    if (!rate.success) return refusal(rate, { message: "Too many requests" });
    const sp = req.nextUrl.searchParams;
    const kind = sp.get("kind")?.toUpperCase();
    const suppressions = await listSuppressions(user.id, {
      query: sp.get("q") ?? undefined,
      kind: (KINDS as readonly string[]).includes(kind ?? "") ? (kind as (typeof KINDS)[number]) : undefined,
      includeUndone: sp.get("includeUndone") === "1" || sp.get("includeUndone") === "true",
      limit: Number(sp.get("limit") ?? 100) || 100,
    });
    return NextResponse.json({ suppressions });
  } catch (e) {
    return errorResponse(e, "GET /api/outreach/suppressions");
  }
}

const addSchema = z.object({
  kind: z.enum(KINDS).optional(),
  value: z.string().trim().min(1).max(320),
  reason: z.enum(["manual", "complaint"]).optional(),
  note: z.string().max(300).optional(),
});

// POST /api/outreach/suppressions
//   application/json { kind?, value, reason?: "manual"|"complaint", note? } -> { suppression }
//   text/csv (kind,value[,reason] with header, or one value per line)       -> { added, errors, errorCount }
export async function POST(req: NextRequest) {
  try {
    const user = await getAuthenticatedUser();
    const rate = await checkRateLimit(`outreach-suppressions-add:${user.id}`, 30, 60_000);
    if (!rate.success) return refusal(rate, { message: "Too many requests" });
    const type = req.headers.get("content-type") ?? "";
    if (type.includes("text/csv") || type.includes("text/plain")) {
      const text = await req.text();
      if (text.length > MAX_CSV_BYTES) return NextResponse.json({ error: "CSV is too large (2 MB max)" }, { status: 413 });
      return NextResponse.json(await importSuppressionsCsv(user.id, text));
    }
    const parsed = addSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Invalid suppression", details: parsed.error.flatten() }, { status: 400 });
    return NextResponse.json({ suppression: await addSuppression(user.id, parsed.data) }, { status: 201 });
  } catch (e) {
    return errorResponse(e, "POST /api/outreach/suppressions");
  }
}

// DELETE /api/outreach/suppressions?id=<id>  (or JSON { id })
// "Undo opt-out": HUMAN ONLY. Sets undoneAt; the row stays for the audit trail.
// Returns { suppression }.
export async function DELETE(req: NextRequest) {
  try {
    const user = await getAuthenticatedUser();
    const rate = await checkRateLimit(`outreach-suppressions-undo:${user.id}`, 20, 60_000);
    if (!rate.success) return refusal(rate, { message: "Too many requests" });
    let id = req.nextUrl.searchParams.get("id");
    if (!id) {
      const body = (await req.json().catch(() => null)) as { id?: unknown } | null;
      id = typeof body?.id === "string" ? body.id : null;
    }
    if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
    return NextResponse.json({ suppression: await undoSuppression(user.id, id) });
  } catch (e) {
    return errorResponse(e, "DELETE /api/outreach/suppressions");
  }
}
