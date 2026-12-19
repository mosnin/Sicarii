import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth-utils";
import { OpError } from "@/lib/op-error";
import { openOpportunity } from "@/lib/opportunities";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { account } = await getAuthContext();
    if (req.headers.get("content-type")?.split(";")[0] !== "application/json") throw new OpError("JSON required.", 415);
    const body = await req.json().catch(() => null);
    const result = await openOpportunity(account.id, (await params).id, body);
    return NextResponse.json(result, { status: result.created ? 201 : 200 });
  } catch (error) {
    if (error instanceof NextResponse) return error;
    if (error instanceof OpError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "Purchase could not be confirmed. Retry with the same key." }, { status: 500 });
  }
}
