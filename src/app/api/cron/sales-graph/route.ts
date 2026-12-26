import { createHash, timingSafeEqual } from "node:crypto";

import { NextRequest, NextResponse } from "next/server";

function authorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const digest = (v: string) => createHash("sha256").update(v).digest();
  return timingSafeEqual(digest(req.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`));
}

import { syncGraph } from "@/lib/sales/graph";
import { observed } from "@/lib/admetos/observability";

export async function GET(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return observed("scalar.graph.sync", async () => {
    try {
      return NextResponse.json(await syncGraph());
    } catch {
      return NextResponse.json({ error: "Graph sync deferred" }, { status: 503 });
    }
  });
}
