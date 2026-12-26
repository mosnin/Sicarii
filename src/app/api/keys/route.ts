import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getAuthContext, getAuthenticatedUser } from "@/lib/auth-utils";
import { adminChange } from "@/lib/admetos/admin";
import { OpError } from "@/lib/op-error";
import { generateApiKey } from "@/lib/api-auth";
import { checkRateLimit, refusal } from "@/lib/rate-limit";

const select = {
  id: true,
  name: true,
  prefix: true,
  last4: true,
  lastUsedAt: true,
  revokedAt: true,
  createdAt: true,
  orbColor: true,
} as const;

// GET /api/keys - list the user's API keys (never returns the secret).
export async function GET() {
  try {
    const user = await getAuthenticatedUser();
    const keys = await prisma.apiKey.findMany({
      where: { userId: user.id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select,
    });
    return NextResponse.json({ keys }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof NextResponse) return e;
    console.error("GET /api/keys", e);
    return NextResponse.json({ error: "Failed to list keys" }, { status: 500 });
  }
}

const createSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[^\p{Cc}\p{Cf}]+$/u),
  })
  .strict();

// POST /api/keys - mint a key. The plaintext is returned exactly once. In a
// team workspace, keys are workspace-scoped (multiple agents share the team
// CRM + pooled meter); only org admins may mint them, and the minting member
// is stamped for attribution.
export async function POST(req: NextRequest) {
  try {
    const ctx = await getAuthContext();
    const user = ctx.account;
    if (ctx.workspaceRole !== "admin") {
      return NextResponse.json(
        { error: "Only a team admin can create workspace API keys." },
        { status: 403 },
      );
    }
    const rate = await checkRateLimit(`keys:create:${user.id}`, 10, 60 * 60_000);
    if (!rate.success) return refusal(rate, { message: "Too many keys created. Try again later." });
    const parsed = createSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Use 1 to 80 visible characters for the key name." },
        { status: 400 },
      );
    }
    const { plaintext, hashedKey, prefix, last4 } = generateApiKey();
    const key = await adminChange(ctx, (tx) =>
      tx.apiKey.create({
        data: {
          userId: user.id,
          name: parsed.data.name,
          hashedKey,
          prefix,
          last4,
          ...(user.id !== ctx.actor.id ? { createdById: ctx.actor.id } : {}),
        },
        select,
      }),
    );
    // `plaintext` is shown once and never persisted.
    return NextResponse.json({ key, plaintext }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof NextResponse) return e;
    if (e instanceof OpError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("POST /api/keys failed");
    return NextResponse.json({ error: "Failed to create key" }, { status: 500 });
  }
}
