// Per-tenant outbound settings (OutreachSettings), created lazily with the
// schema defaults on first read. One row per tenant, never columns on users.

import { lockMembership, withdrawWork, withdrawSchedules } from "@/lib/sales/authority";
import { adminChange } from "@/lib/admetos/admin";
import type { AuthContext } from "@/lib/auth-utils";
import { OpError } from "@/lib/op-error";
import { prisma } from "@/lib/prisma";
import type { OutreachSettings } from "@/generated/prisma/client";

export type { OutreachSettings };

/** The schema defaults, in code too, so a row that came back partial (or a fresh tenant read before the row lands) still has every knob. Keep in step with prisma/schema.prisma. */
export const OUTREACH_DEFAULTS: Omit<OutreachSettings, "id" | "userId" | "createdAt" | "updatedAt"> = {
  sendingPaused: false,
  sendingPausedReason: null,
  sendingPausedAt: null,
  maxBounceRate: 0.05,
  autopilot: false,
  autopilotSince: null,
  autopilotBy: null,
  autopilotIncludeWaiting: false,
  maxDailySends: 50,
  sendWindowStart: 8,
  sendWindowEnd: 17,
  sendWindowDays: [1, 2, 3, 4, 5],
  defaultTimezone: "America/New_York",
  sendToRisky: false,
  postalAddress: null,
  optOutLine: "If this isn't relevant, reply \"stop\" and I won't write again.",
  senderCountry: "US",
  allowedLinkDomains: [],
  allowedPhones: [],
  sequenceLength: 3,
  followUpDays: [3, 5],
  followUps: true,
  requireTip: true,
  minFitScore: 0,
  emailRules: null,
  humanizer: false,
  signatureHtml: null,
  offer: null,
  handoffUrl: null,
  formSenders: [],
  agentAccessEnabled: true,
  agentMayBuy: true,
  twilioCredentials: null,
  twilioWebhookKey: null,
  trainedFromUrl: null,
  trainedAt: null,
  confirmedSignals: [],
  customPlaybooks: null,
};

export async function getOutreachSettings(userId: string): Promise<OutreachSettings> {
  const found = await prisma.outreachSettings.findUnique({ where: { userId } });
  const row =
    found ??
    // Racing first readers must never rewrite a row another reader just
    // initialized. A no-op UPDATE can invalidate an access snapshot.
    (await prisma.outreachSettings
      .upsert({ where: { userId }, create: { userId }, update: {} })
      .catch(async (error) => {
        if (error?.code !== "P2002") throw error;
        return prisma.outreachSettings.findUniqueOrThrow({ where: { userId } });
      }));
  const base = { id: "", userId, createdAt: new Date(0), updatedAt: new Date(0), ...OUTREACH_DEFAULTS };
  return { ...base, ...row };
}

export type OutreachSettingsPatch = Partial<
  Omit<OutreachSettings, "id" | "userId" | "createdAt" | "updatedAt" | "offer" | "customPlaybooks">
> & { offer?: unknown };

export async function updateOutreachSettings(
  userId: string,
  patch: OutreachSettingsPatch,
): Promise<OutreachSettings> {
  await getOutreachSettings(userId);
  const { offer, ...rest } = patch;
  const update = {
    where: { userId },
    data: { ...rest, ...(offer !== undefined ? { offer: offer as object } : {}) },
  };
  if (patch.agentAccessEnabled !== false && patch.agentMayBuy !== false) return prisma.outreachSettings.update(update);
  return prisma.$transaction(async (tx) => {
    await lockMembership(tx, userId);
    const row = await tx.outreachSettings.update(update);
    if (patch.agentAccessEnabled === false) await withdrawWork(tx, userId, "agents");
    else await withdrawSchedules(tx, userId);
    return row;
  });
}

// Both settings screens and the backwards-compatible agent controls use one
// write path. Check cross-field rules against the committed row while locked.
export function changeWorkspaceSettings(ctx: AuthContext, patch: OutreachSettingsPatch) {
  const userId = ctx.account.id;
  return adminChange(ctx, async (tx) => {
    const { offer, ...rest } = patch;
    const data = { ...rest, ...(offer !== undefined ? { offer: offer as object } : {}) };
    const settings = await tx.outreachSettings.upsert({
      where: { userId },
      create: { userId, ...data },
      update: data,
    });
    if (
      (patch.sendWindowStart !== undefined || patch.sendWindowEnd !== undefined) &&
      settings.sendWindowStart >= settings.sendWindowEnd
    )
      throw new OpError("Choose a start time before the end time.", 400);
    if (patch.agentAccessEnabled === false) await withdrawWork(tx, userId, "agents");
    else if (patch.agentMayBuy === false) await withdrawSchedules(tx, userId);
    return settings;
  });
}
