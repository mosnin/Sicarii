export const maxDuration = 60;
import { NextRequest, NextResponse } from "next/server";
import { enrichContactField } from "@/lib/contact-enrich";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getAuthenticatedUser } from "@/lib/auth-utils";
import { checkRateLimit, refusal } from "@/lib/rate-limit";
import { OpError } from "@/lib/op-error";

const schema = z.object({ ids: z.array(z.string().uuid()).min(1).max(25) });

// POST /api/contacts/bulk-enrich - fill missing linkedin/email/phone for many
// contacts at once. Sequential + capped.
export async function POST(req: NextRequest) {
  try {
    const user = await getAuthenticatedUser();
    const rate = await checkRateLimit(`contacts:bulk-enrich:${user.id}`, 5, 60_000);
    if (!rate.success) return refusal(rate, { message: "Too many requests" });

    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Provide ids: string[]" }, { status: 400 });

    const contacts = await prisma.contact.findMany({
      where: { userId: user.id, id: { in: parsed.data.ids } },
      select: { id:true,linkedin:true,email:true,phone:true },
    });

    let enriched=0, fieldsFilled=0;
    let outOfCredits=false;
    for(const c of contacts){
      let filled=0;
      for(const field of ["linkedin","email","phone"] as const){
        if(c[field])continue;
        try{
          const result=await enrichContactField(user.id,c.id,field);
          if(result.value)filled++;
        } catch(error){
          if(error instanceof OpError&&error.status===402){outOfCredits=true;break;}
          if(error instanceof OpError&&[400,404,501,502].includes(error.status)&&!error.wallet)continue;
          throw error;
        }
      }
      if(filled)enriched++;
      fieldsFilled+=filled;
      if(outOfCredits)break;
    }

    if (outOfCredits && enriched === 0) {
      return NextResponse.json(
        { error: "Insufficient available credits. Review the workspace wallet." },
        { status: 402 },
      );
    }
    return NextResponse.json({ enriched, fieldsFilled, total: contacts.length, outOfCredits });
  } catch (e) {
    if (e instanceof NextResponse) return e;
    if (e instanceof OpError) return NextResponse.json({error:e.message},{status:e.status});
    console.error("Bulk contacts enrichment failed");
    return NextResponse.json({ error: "Bulk enrichment failed" }, { status: 500 });
  }
}
