import { NextResponse } from "next/server";
import { getAuthContext } from "@/lib/auth-utils";
import { OpError } from "@/lib/op-error";
import { recordReview, reviewOptions } from "@/lib/opportunity-review";

type Context = { params: Promise<{ id: string }> };
function failure(error: unknown) {
  if (error instanceof NextResponse) return error;
  if (error instanceof OpError) return NextResponse.json({ error: error.message }, { status: error.status });
  return NextResponse.json({ error: "Review unavailable. Please retry." }, { status: 500 });
}

export async function GET(_req: Request, { params }: Context) {
  try {
    const { account } = await getAuthContext();
    return NextResponse.json(await reviewOptions(account.id, (await params).id), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (e) { return failure(e); }
}

export async function POST(req: Request, { params }: Context) {
  try {
    const { account, actor } = await getAuthContext();
    if (req.headers.get("content-type")?.split(";")[0] !== "application/json") {
      return NextResponse.json({ error: "JSON required." }, { status: 415 });
    }
    const body = await req.json().catch(() => null);
    return NextResponse.json(await recordReview(account.id, actor.id, (await params).id, body), { status: 201 });
  } catch (e) { return failure(e); }
}
