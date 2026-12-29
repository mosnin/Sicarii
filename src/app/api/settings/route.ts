import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { adminChange } from "@/lib/admetos/admin";
import { agentPhoneLast4 } from "@/lib/agentphone";
import { OpError } from "@/lib/op-error";
import { seal } from "@/lib/outreach/secret-box";
import { getWorkspaceAdmin } from "@/lib/auth-utils";

const patchSchema = z.object({
  productContext: z.string().max(20000).optional(),
  expectedProductContext: z.string().max(20000).optional(),
  agentMailApiKey: z.string().trim().max(300).optional(),
  agentPhoneApiKey: z.string().trim().max(300).optional(),
  taskWebhookUrl: z
    .string()
    .trim()
    .max(500)
    // HTTPS only: the outbound webhook sender (safeHttpUrl) rejects http, so
    // accepting it here would silently save a URL that never fires. Match the
    // send-time guard and fail fast with a clear message instead.
    .refine((v) => v === "" || /^https:\/\/.+/i.test(v), "Must be an https:// URL")
    .optional(),
  autoRadar: z.boolean().optional(),
});

// PATCH /api/settings - update the current user's per-user settings
// (productContext = what you're selling; agentMailApiKey = connected email key).
export async function PATCH(req: NextRequest) {
  try {
    const ctx = await getWorkspaceAdmin();
    const user = ctx.account;
    const json = await req.json().catch(() => null);
    const parsed = patchSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid settings", details: parsed.error.flatten() },
        { status: 400 },
      );
    }

    const data: {
      productContext?: string;
      agentMailApiKey?: string | null;
      agentPhoneApiKey?: string | null;
      voiceEnabled?: boolean;
      voiceInboundSecret?: null;
      taskWebhookUrl?: string | null;
      autoRadar?: boolean;
    } = {};
    if (parsed.data.productContext !== undefined) {
      data.productContext = parsed.data.productContext;
    }
    if (parsed.data.agentMailApiKey !== undefined) {
      // Empty string clears the key.
      data.agentMailApiKey = parsed.data.agentMailApiKey ? seal(parsed.data.agentMailApiKey) : null;
    }
    if (parsed.data.agentPhoneApiKey !== undefined) {
      data.agentPhoneApiKey = parsed.data.agentPhoneApiKey ? seal(parsed.data.agentPhoneApiKey) : null;
      // A provider replacement invalidates the old webhook immediately.
      data.voiceEnabled = false;
      data.voiceInboundSecret = null;
    }
    if (parsed.data.taskWebhookUrl !== undefined) {
      data.taskWebhookUrl = parsed.data.taskWebhookUrl || null;
    }
    if (parsed.data.autoRadar !== undefined) {
      data.autoRadar = parsed.data.autoRadar;
    }

    if (Object.keys(data).length === 0) {
      return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
    }

    const updated = await adminChange(ctx, async (tx) => {
      const expected = parsed.data.expectedProductContext;
      if (expected !== undefined && data.productContext !== undefined) {
        const [current] = await tx.$queryRaw<{ productContext: string | null }[]>`
          SELECT "productContext" FROM users WHERE id=${user.id} FOR UPDATE`;
        if (!current || (current.productContext ?? "") !== expected)
          throw new OpError("Product notes changed. Copy your edits and reload to compare.", 409);
      }
      const saved = await tx.user.update({ where: { id: user.id }, data });
      if (data.agentMailApiKey !== undefined) {
        await tx.mailbox.updateMany({
          where: { userId: user.id, provider: "AGENTMAIL" },
          data: {
            status: "PAUSED",
            statusReason: data.agentMailApiKey
              ? "AgentMail key changed. Check the sender before resuming."
              : "AgentMail disconnected. Reconnect it in Settings.",
          },
        });
      }
      if (data.autoRadar !== undefined) {
        await tx.intentMonitor.updateMany({
          where: { userId: user.id, autoSeeded: true },
          data: { active: data.autoRadar },
        });
      }
      return saved;
    });

    return NextResponse.json({
      ok: true,
      productContext: updated.productContext ?? "",
      agentMailConnected: Boolean(updated.agentMailApiKey),
      agentPhoneKeyLast4: agentPhoneLast4(updated.agentPhoneApiKey),
      taskWebhookUrl: updated.taskWebhookUrl ?? "",
      autoRadar: updated.autoRadar,
    });
  } catch (e) {
    if (e instanceof NextResponse) return e;
    if (e instanceof OpError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("PATCH /api/settings failed");
    return NextResponse.json({ error: "Failed to save settings" }, { status: 500 });
  }
}
