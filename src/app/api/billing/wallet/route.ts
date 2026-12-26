import { z } from "zod";
import { NextResponse } from "next/server";
import { observed } from "@/lib/admetos/observability";
import { requireSameView } from "@/lib/admetos/scope";
import { adminRoute, humanRoute, parseBody } from "@/lib/outreach/send-routes";
import { OpError } from "@/lib/op-error";
import { getBilling } from "@/lib/credits";
import { receiptPage, status } from "@/lib/wallet/status";
import { retryReceipt } from "@/lib/wallet/meter";
import { freeze, thaw, migrate } from "@/lib/wallet/transfer";
import { topUpChallenge, purchaseMode } from "@/lib/wallet/fund";

const response = (body: unknown) =>
  NextResponse.json(body, { headers: { "cache-control": "private, no-store" } });
export function GET(req: Request) {
  return observed(
    "scalar.wallet.read",
    () =>
      humanRoute("GET wallet", "wallet-read", 90, async ({ userId, actorId, admin }) => {
        requireSameView(req, userId, actorId);
        const params = new URL(req.url).searchParams;
        if (params.get("view") === "balance") return response(await getBilling(userId));
        const q = receiptPage.safeParse(Object.fromEntries(params));
        if (!q.success) throw new OpError("Invalid wallet page.", 400);
        return response(await status({ userId, actor: "human:" + actorId }, admin, q.data));
      }),
    req.headers.get("traceparent"),
    2,
  );
}

const changes = z.discriminatedUnion("action", [
  z
    .object({
      action: z.enum(["freeze", "transfer", "cancel"]),
      credits: z.number().int().nonnegative(),
      confirmed: z.literal(true),
    })
    .strict(),
  z.object({ action: z.literal("reconcile"), id: z.string().uuid() }).strict(),
  z.object({ action: z.literal("fund"), credits: z.number().int().min(100).max(100000) }).strict(),
]);
export function POST(req: Request) {
  return adminRoute("POST wallet", "wallet-manage", 15, async ({ userId, actorId }) => {
    requireSameView(req, userId, actorId);
    const c = { userId, actor: "human:" + actorId };
    const body = await parseBody(req, changes);
    const op = body.action === "reconcile" || body.action === "fund" ? body.action : "transfer";
    return observed(
      "scalar.wallet." + op,
      async () => {
        if (body.action === "fund") {
          if ((await purchaseMode(userId)) !== "admetos")
            throw new OpError("Use local billing for this workspace.", 409);
          return response(await topUpChallenge(userId, body.credits, false));
        }
        if (body.action === "reconcile") await retryReceipt(userId, body.id, true);
        else if (body.action === "cancel") await thaw(c, body.credits);
        else if (body.action === "freeze") await freeze(c, body.credits);
        else await migrate(c, body.credits);
        return response({ ok: true });
      },
      req.headers.get("traceparent"),
      2,
    );
  });
}
