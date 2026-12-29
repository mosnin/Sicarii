import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth-utils";
import { OpError } from "@/lib/op-error";
import { committeeHistory, setCommittee } from "@/lib/opportunities";

type Context = { params: Promise<{ id: string }> };
function failure(error: unknown) {
  if (error instanceof NextResponse) return error;
  if (error instanceof OpError) return NextResponse.json({ error: error.message }, { status: error.status });
  return NextResponse.json({ error: "Committee unavailable. Refresh and retry." }, { status: 500 });
}
export async function GET(_req: Request, { params }: Context) {
  try {
    const { account } = await getAuthContext();
    return NextResponse.json(await committeeHistory(account.id, (await params).id), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) { return failure(error); }
}
export async function PUT(req: Request, { params }: Context) {
  try {
    const { account, actor } = await getAuthContext();
    if (req.headers.get("content-type")?.split(";")[0] !== "application/json") throw new OpError("JSON required.", 415);
    const body = await req.json().catch(() => null);
    return NextResponse.json(await setCommittee(account.id, actor.id, (await params).id, body));
  } catch (error) { return failure(error); }
}
