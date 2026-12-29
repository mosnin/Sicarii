import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth-utils";
import { OpError } from "@/lib/op-error";
import { pipelineForecast } from "@/lib/pipeline-forecast";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { account } = await getAuthContext();
    return NextResponse.json(await pipelineForecast(account.id, (await params).id), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (e) {
    if (e instanceof NextResponse) return e;
    if (e instanceof OpError) return NextResponse.json({ error: e.message }, { status: e.status });
    return NextResponse.json({ error: "Forecast unavailable. Please retry." }, { status: 500 });
  }
}
