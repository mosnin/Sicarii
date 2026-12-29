export const maxDuration = 60;
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getAuthenticatedUser } from "@/lib/auth-utils";
import { checkRateLimit, refusal } from "@/lib/rate-limit";
import { isExploriumConfigured } from "@/lib/explorium";
import { OpError, enrichEntity } from "@/lib/crm-operations";

const schema = z.object({ ids: z.array(z.string().uuid()).min(1).max(25) });

// POST /api/entities/bulk-enrich - firmographics-enrich many entities at once.
// Sequential + capped so a serverless invocation stays within budget.
export async function POST(req: NextRequest) {
  try {
    const user = await getAuthenticatedUser();
    const rate = await checkRateLimit(`entities:bulk-enrich:${user.id}`, 5, 60_000);
    if (!rate.success) return refusal(rate, { message: "Too many requests" });
    if (!isExploriumConfigured()) {
      return NextResponse.json({ error: "Explorium is not configured." }, { status: 501 });
    }

    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Provide ids: string[]" }, { status: 400 });

    const entities = await prisma.entity.findMany({
      where: { userId: user.id, id: { in: parsed.data.ids } },
    });

    let enriched = 0;
    let skipped = 0;
    let outOfCredits = false;
    for (const entity of entities) {
      if (!entity.domain) { skipped++; continue; }
      const existing=entity.enrichment;
      if(existing&&typeof existing==="object"&&!Array.isArray(existing)&&existing.firmographics){skipped++;continue;}
      try {
        await enrichEntity(user.id,entity.id);
        enriched++;
      }catch(error){
        if(error instanceof OpError&&error.status===402){outOfCredits=true;break;}
        if(error instanceof OpError&&error.status===404){skipped++;continue;}
        throw error;
      }
    }
    if (outOfCredits && enriched === 0) {
      return NextResponse.json(
        { error: "Insufficient available credits. Review the workspace wallet." },
        { status: 402 },
      );
    }
    return NextResponse.json({ enriched, skipped, outOfCredits });
  } catch (e) {
    if (e instanceof NextResponse) return e;
    if (e instanceof OpError) return NextResponse.json({error:e.message},{status:e.status});
    console.error("Bulk entities enrichment failed");
    return NextResponse.json({ error: "Bulk enrichment failed" }, { status: 500 });
  }
}
