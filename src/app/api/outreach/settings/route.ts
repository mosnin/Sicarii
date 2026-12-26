import { OpError } from "@/lib/op-error";
import { z } from "zod";
import { humanRoute, parseBody } from "@/lib/outreach/send-routes";
import { getOutreachSettings, updateOutreachSettings } from "@/lib/outreach/settings";
import { isValidZone } from "@/lib/outreach/send-window";

// The row holds the sealed Twilio credentials and the hashed webhook key.
// Neither ever leaves the server; the texting endpoints say whether it is set.
function forBrowser<T extends { twilioCredentials?: unknown; twilioWebhookKey?: unknown }>(s: T) {
  const { twilioCredentials, twilioWebhookKey, ...rest } = s;
  return { ...rest, twilioConnected: Boolean(twilioCredentials && twilioWebhookKey) };
}

// GET /api/outreach/settings - every knob of the outbound loop.
export async function GET() {
  return humanRoute("GET /api/outreach/settings", "settings-read", 60, async ({ userId }) => ({ settings: forBrowser(await getOutreachSettings(userId)) }));
}

const hour = z.number().int().min(0).max(24);
const offerSchema = z
  .object({
    goal: z.enum(["book_call", "start_trial", "get_reply"]),
    text: z.string().max(2000).optional(),
    bookingMethod: z.string().max(100).optional(),
    bookingUrl: z.string().url().max(500).optional(),
  })
  .nullable();

// Autopilot and pause have their own endpoints (confirm word, audit reason).
const patchSchema = z
  .object({
    maxBounceRate: z.number().min(0.005).max(0.5),
    maxDailySends: z.number().int().min(0).max(5000),
    sendWindowStart: hour,
    sendWindowEnd: hour,
    sendWindowDays: z.array(z.number().int().min(0).max(6)).max(7),
    defaultTimezone: z.string().max(64).refine(isValidZone, "is not an IANA time zone"),
    sendToRisky: z.boolean(),
    postalAddress: z.string().trim().max(500).nullable(),
    optOutLine: z.string().trim().min(1).max(300),
    senderCountry: z.string().trim().length(2).toUpperCase(),
    allowedLinkDomains: z.array(z.string().trim().toLowerCase().max(253)).max(50),
    allowedPhones: z.array(z.string().trim().max(40)).max(20),
    sequenceLength: z.number().int().min(1).max(10),
    followUpDays: z.array(z.number().int().min(1).max(60)).max(9),
    followUps: z.boolean(),
    requireTip: z.boolean(),
    minFitScore: z.number().int().min(0).max(100),
    emailRules: z.string().max(10000).nullable(),
    humanizer: z.boolean(),
    // Logo signatures inline as HTML: capped at 100 KB.
    signatureHtml: z.string().max(100_000).nullable(),
    offer: offerSchema,
    handoffUrl: z.string().url().max(500).nullable(),
    agentAccessEnabled: z.boolean(),
    agentMayBuy: z.boolean(),
  })
  .partial()
  .strict()
  .refine((p) => p.sendWindowStart === undefined || p.sendWindowEnd === undefined || p.sendWindowStart < p.sendWindowEnd, {
    message: "sendWindowStart must be before sendWindowEnd",
  });

// PATCH /api/outreach/settings - human session only.
export async function PATCH(req: Request) {
  return humanRoute("PATCH /api/outreach/settings", "settings-write", 30, async ({ userId,admin }) => {
    if(!admin) throw new OpError("Admin required",403);
    const patch = await parseBody(req, patchSchema);
    if (patch.sendWindowDays) patch.sendWindowDays = [...new Set(patch.sendWindowDays)].sort();
    return { settings: forBrowser(await updateOutreachSettings(userId, patch)) };
  });
}
