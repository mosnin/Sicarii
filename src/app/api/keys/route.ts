import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getAuthContext, getAuthenticatedUser } from "@/lib/auth-utils";
import { adminChange } from "@/lib/admetos/admin";
import { OpError } from "@/lib/op-error";
import { KEY_LIFETIMES, KEY_PROFILES, isProjectProfile } from "@/lib/mcp/key-profiles";
import { generateApiKey } from "@/lib/api-auth";
import { checkRateLimit, refusal } from "@/lib/rate-limit";

const select = {
  id: true,
  name: true,
  prefix: true,
  last4: true,
  accessProfile: true,
  expiresAt: true,
  projectId: true,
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
    const ids = [...new Set(keys.flatMap((key) => (key.projectId ? [key.projectId] : [])))];
    const names = ids.length
      ? await prisma.salesProject.findMany({
          where: { userId: user.id, id: { in: ids } },
          select: { id: true, name: true },
        })
      : [];
    const projects = new Map(names.map((p) => [p.id, p.name]));
    return NextResponse.json(
      {
        keys: keys.map((key) => ({
          ...key,
          projectName: key.projectId ? (projects.get(key.projectId) ?? null) : null,
        })),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    if (e instanceof NextResponse) return e;
    console.error("GET /api/keys", e);
    return NextResponse.json({ error: "Failed to list keys" }, { status: 500 });
  }
}

const createSchema = z
  .object({
    accessProfile: z.enum(KEY_PROFILES).default("observer"),
    days: z
      .number()
      .int()
      .refine((days) => KEY_LIFETIMES.some((n) => n === days))
      .default(30),
    projectId: z.string().uuid().optional(),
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
        { error: "Use a name of 1 to 80 visible characters, a valid permission level and an expiry." },
        { status: 400 },
      );
    }
    const { accessProfile, days, projectId } = parsed.data;
    if (isProjectProfile(accessProfile) !== Boolean(projectId))
      return NextResponse.json(
        { error: "Choose one project for worker and coordinator access only." },
        { status: 400 },
      );
    const { plaintext, hashedKey, prefix, last4 } = generateApiKey();
    const key = await adminChange(ctx, async (tx) => {
      const project = projectId
        ? await tx.salesProject.findFirst({
            where: { id: projectId, userId: user.id },
            select: { name: true },
          })
        : null;
      if (projectId && !project) throw new OpError("Project not found in this workspace.", 404);
      const created = await tx.apiKey.create({
        data: {
          userId: user.id,
          name: parsed.data.name,
          accessProfile,
          projectId: projectId ?? null,
          expiresAt: new Date(Date.now() + days * 86_400_000),
          hashedKey,
          prefix,
          last4,
          ...(user.id !== ctx.actor.id ? { createdById: ctx.actor.id } : {}),
        },
        select,
      });
      return { ...created, projectName: project?.name ?? null };
    });
    // `plaintext` is shown once and never persisted.
    return NextResponse.json({ key, plaintext }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof NextResponse) return e;
    if (e instanceof OpError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("POST /api/keys failed");
    return NextResponse.json({ error: "Failed to create key" }, { status: 500 });
  }
}
