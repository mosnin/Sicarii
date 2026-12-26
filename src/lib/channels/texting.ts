// Texting over the operator's own Twilio account (Card 0020, gap row 48).
//
// - Credentials { accountSid, authToken, fromNumber } are per tenant and sealed
//   with the secret box; there is no Scalar-wide Twilio key.
// - Inbound texts arrive at /api/webhooks/twilio?t=<webhookToken>. The token
//   only picks the tenant (looked up by its sha256); the request is trusted only
//   after X-Twilio-Signature verifies against that tenant's auth token.
// - Every outgoing text is a draft first (an agent may draft) and leaves only
//   when a person approves it in the app (REST, human session). The consent
//   gate (consent.ts) runs at draft and again at send. No calling, ever.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { clampListLimit } from "@/lib/crm-operations";
import { openJson, sealJson } from "@/lib/outreach/secret-box";
import { suppress } from "@/lib/outreach/suppression";
import { emitEvent } from "@/lib/outreach/events";
import { getOutreachSettings } from "@/lib/outreach/settings";
import { appBaseUrl } from "@/lib/channels/app-url";
import { assertTextAllowed, checkTextConsent, normalizePhone, requirePhone, revokeConsent } from "@/lib/channels/consent";

export const MAX_TEXT_CHARS = 1600; // Twilio's own ceiling for one message
export const MAX_WAITING_TEXT_DRAFTS = 50;
const TWILIO_API = "https://api.twilio.com/2010-04-01";

export interface TwilioCredentials {
  accountSid: string;
  authToken: string;
  fromNumber: string;
  webhookToken: string;
}

/* ------------------------------- Pure parts ------------------------------ */

/**
 * Twilio's request signature: base64(HMAC-SHA1(authToken, url + each POST
 * param name and value, sorted by name, concatenated)). `url` is the full URL
 * Twilio called, query string included.
 */
export function twilioSignature(authToken: string, url: string, params: Record<string, string>): string {
  const data = Object.keys(params)
    .sort()
    .reduce((acc, k) => acc + k + params[k], url);
  return createHmac("sha1", authToken).update(Buffer.from(data, "utf8")).digest("base64");
}

export function verifyTwilioSignature(authToken: string, signature: string | null, urls: string[], params: Record<string, string>): boolean {
  if (!signature) return false;
  const got = Buffer.from(signature);
  return urls.some((url) => {
    const want = Buffer.from(twilioSignature(authToken, url, params));
    return want.length === got.length && timingSafeEqual(want, got);
  });
}

export const STOP_KEYWORDS = ["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "OPTOUT", "REVOKE"] as const;
export const START_KEYWORDS = ["START", "UNSTOP", "YES"] as const;

/** Classify an inbound text: a carrier opt-out keyword is the whole message (case and punctuation ignored). */
export function classifyKeyword(body: string): "stop" | "start" | null {
  const word = String(body ?? "")
    .trim()
    .replace(/[^A-Za-z]/g, "")
    .toUpperCase();
  if ((STOP_KEYWORDS as readonly string[]).includes(word)) return "stop";
  if ((START_KEYWORDS as readonly string[]).includes(word)) return "start";
  return null;
}

export function hashWebhookToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function twilioWebhookUrl(token: string): string {
  return `${appBaseUrl()}/api/webhooks/twilio?t=${encodeURIComponent(token)}`;
}

/* ------------------------------ Credentials ------------------------------ */

async function loadCredentials(userId: string): Promise<TwilioCredentials | null> {
  const s = await getOutreachSettings(userId);
  if (!s.twilioCredentials) return null;
  return openJson<TwilioCredentials>(s.twilioCredentials);
}

async function requireCredentials(userId: string): Promise<TwilioCredentials> {
  const c = await loadCredentials(userId);
  if (!c) throw new OpError("Texting is not set up. Connect your Twilio account in Settings first.", 501);
  return c;
}

function basicAuth(c: { accountSid: string; authToken: string }): string {
  return `Basic ${Buffer.from(`${c.accountSid}:${c.authToken}`).toString("base64")}`;
}

export async function getTwilioStatus(userId: string) {
  const c = await loadCredentials(userId);
  if (!c) return { configured: false as const };
  return {
    configured: true as const,
    accountSid: `${c.accountSid.slice(0, 6)}...${c.accountSid.slice(-4)}`,
    fromNumber: c.fromNumber,
    webhookUrl: twilioWebhookUrl(c.webhookToken),
  };
}

/** Save (or replace) the tenant's Twilio account after checking it with Twilio. Human only. */
export async function setTwilioCredentials(
  userId: string,
  input: { accountSid: string; authToken: string; fromNumber: string },
  fetcher: typeof fetch = fetch,
) {
  const accountSid = input.accountSid.trim();
  const authToken = input.authToken.trim();
  if (!/^AC[0-9a-f]{32}$/i.test(accountSid)) throw new OpError("The Account SID starts with AC followed by 32 characters.", 400);
  if (!/^[0-9a-f]{32}$/i.test(authToken)) throw new OpError("The Auth Token is 32 characters, from the Twilio console.", 400);
  const settings = await getOutreachSettings(userId);
  const fromNumber = normalizePhone(input.fromNumber, settings.senderCountry);
  if (!fromNumber) throw new OpError("The sending number must be a Twilio number in the format +15551234567.", 400);

  const res = await fetcher(`${TWILIO_API}/Accounts/${accountSid}.json`, {
    headers: { Authorization: basicAuth({ accountSid, authToken }) },
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  if (!res) throw new OpError("Could not reach Twilio to check these details. Try again.", 502);
  if (res.status === 401 || res.status === 404) throw new OpError("Twilio did not accept that Account SID and Auth Token.", 400);
  if (!res.ok) throw new OpError(`Twilio answered ${res.status} while checking the account.`, 502);

  // Keep the inbound URL stable across a credential update.
  const previous = settings.twilioCredentials ? openJson<TwilioCredentials>(settings.twilioCredentials) : null;
  const webhookToken = previous?.webhookToken ?? randomBytes(24).toString("base64url");
  await prisma.outreachSettings.update({
    where: { userId },
    data: {
      twilioCredentials: sealJson({ accountSid, authToken, fromNumber, webhookToken } satisfies TwilioCredentials),
      twilioWebhookKey: hashWebhookToken(webhookToken),
    },
  });
  return getTwilioStatus(userId);
}

export async function deleteTwilioCredentials(userId: string) {
  await getOutreachSettings(userId);
  await prisma.outreachSettings.update({ where: { userId }, data: { twilioCredentials: null, twilioWebhookKey: null } });
  return { configured: false };
}

/* --------------------------------- Texts --------------------------------- */

const textSelect = {
  id: true,
  contactId: true,
  direction: true,
  phone: true,
  body: true,
  status: true,
  error: true,
  sentAt: true,
  createdAt: true,
} as const;

export function listTexts(userId: string, opts: { phone?: string; contactId?: string; status?: string; limit?: number } = {}) {
  return prisma.textMessage.findMany({
    where: {
      userId,
      ...(opts.phone ? { phone: opts.phone } : {}),
      ...(opts.contactId ? { contactId: opts.contactId } : {}),
      ...(opts.status ? { status: opts.status } : {}),
    },
    select: textSelect,
    orderBy: { createdAt: "desc" },
    take: clampListLimit(opts.limit),
  });
}

async function resolveRecipient(userId: string, input: { phone?: string; contactId?: string }) {
  if (input.contactId) {
    const c = await prisma.contact.findFirst({ where: { id: input.contactId, userId }, select: { id: true, phone: true } });
    if (!c) throw new OpError("Contact not found", 404);
    const raw = input.phone ?? c.phone;
    if (!raw) throw new OpError("This contact has no phone number on file.", 400);
    return { contactId: c.id, phone: await requirePhone(userId, raw) };
  }
  if (!input.phone) throw new OpError("Give a phone number or a contactId.", 400);
  const phone = await requirePhone(userId, input.phone);
  const c = await prisma.contact.findFirst({ where: { userId, phone }, select: { id: true } });
  return { contactId: c?.id ?? null, phone };
}

function cleanBody(body: string): string {
  const b = String(body ?? "").trim();
  if (!b) throw new OpError("The text is empty.", 400);
  if (b.length > MAX_TEXT_CHARS) throw new OpError(`A text can be at most ${MAX_TEXT_CHARS} characters (this one is ${b.length}).`, 400);
  return b;
}

/**
 * Draft a text (agents and people). Consent and the never-contact list are
 * checked now; quiet hours are checked at send, because a draft written at
 * night reaches nobody until a person approves it in the daytime.
 */
export async function draftText(userId: string, input: { phone?: string; contactId?: string; body: string }) {
  const body = cleanBody(input.body);
  const r = await resolveRecipient(userId, input);
  const d = await checkTextConsent(userId, r.phone, { contactId: r.contactId });
  const hard = d.blocks.filter((b) => b.code !== "quiet_hours");
  if (hard.length > 0) throw new OpError(`Cannot draft a text: ${hard.map((b) => b.message).join(" ")}`, 409);
  const waiting = await prisma.textMessage.count({ where: { userId, direction: "OUTBOUND", status: "draft" } });
  if (waiting >= MAX_WAITING_TEXT_DRAFTS) throw new OpError(`There are already ${waiting} texts waiting for approval. Clear some first.`, 409);
  const row = await prisma.textMessage.create({
    data: { userId, contactId: r.contactId, direction: "OUTBOUND", phone: r.phone, body, status: "draft" },
    select: textSelect,
  });
  return { ...row, quietHoursNow: d.blocks.some((b) => b.code === "quiet_hours") };
}

async function ownedDraft(userId: string, id: string) {
  const t = await prisma.textMessage.findUnique({ where: { id } });
  if (!t || t.userId !== userId) throw new OpError("Text not found", 404);
  if (t.direction !== "OUTBOUND") throw new OpError("That is a received text.", 400);
  return t;
}

export async function updateTextDraft(userId: string, id: string, input: { body: string }) {
  const t = await ownedDraft(userId, id);
  if (t.status !== "draft") throw new OpError("Only a draft can be edited.", 409);
  return prisma.textMessage.update({ where: { id }, data: { body: cleanBody(input.body) }, select: textSelect });
}

export async function discardTextDraft(userId: string, id: string) {
  const t = await ownedDraft(userId, id);
  if (t.status !== "draft") throw new OpError("Only a draft can be discarded.", 409);
  await prisma.textMessage.delete({ where: { id } });
  return { id, discarded: true };
}

/**
 * Approve and send (human session only: never an MCP tool). The full consent
 * gate runs again here, quiet hours included. The row is claimed atomically so
 * a double click can never send twice.
 */
export async function approveAndSendText(userId: string, id: string, fetcher: typeof fetch = fetch) {
  const t = await ownedDraft(userId, id);
  if (t.status !== "draft") throw new OpError(`This text is already ${t.status}.`, 409);
  const creds = await requireCredentials(userId);
  await assertTextAllowed(userId, t.phone, { contactId: t.contactId });

  const claim = await prisma.textMessage.updateMany({ where: { id, userId, status: "draft" }, data: { status: "approved" } });
  if (claim.count === 0) throw new OpError("This text was just approved somewhere else.", 409);

  let res: Response | null = null;
  try {
    res = await fetcher(`${TWILIO_API}/Accounts/${creds.accountSid}/Messages.json`, {
      method: "POST",
      headers: { Authorization: basicAuth(creds), "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ To: t.phone, From: creds.fromNumber, Body: t.body }).toString(),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    // No answer: Twilio may or may not have taken it. Never resend blindly.
    await prisma.textMessage.update({ where: { id }, data: { status: "failed", error: "No answer from Twilio; it may have been sent. Check Twilio before retrying." } });
    throw new OpError("Twilio did not answer. The text may have been sent; check your Twilio logs before trying again.", 502);
  }
  const json = (await res.json().catch(() => ({}))) as { sid?: string; message?: string };
  if (!res.ok) {
    await prisma.textMessage.update({ where: { id }, data: { status: "failed", error: (json.message ?? `HTTP ${res.status}`).slice(0, 500) } });
    throw new OpError(`Twilio refused the text: ${json.message ?? res.status}`, 502);
  }
  return prisma.textMessage.update({
    where: { id },
    data: { status: "sent", sentAt: new Date(), providerSid: json.sid ?? null, error: null },
    select: textSelect,
  });
}

/* -------------------------------- Inbound -------------------------------- */

/** Find the tenant behind a webhook token, or null. */
export async function tenantForWebhookToken(token: string | null): Promise<{ userId: string; creds: TwilioCredentials } | null> {
  if (!token || token.length < 16 || token.length > 128) return null;
  const s = await prisma.outreachSettings.findUnique({
    where: { twilioWebhookKey: hashWebhookToken(token) },
    select: { userId: true, twilioCredentials: true },
  });
  if (!s?.twilioCredentials) return null;
  try {
    const creds = openJson<TwilioCredentials>(s.twilioCredentials);
    return creds.webhookToken === token ? { userId: s.userId, creds } : null;
  } catch {
    return null;
  }
}

/** Store a verified inbound text and act on opt-out keywords. Idempotent on MessageSid. */
export async function receiveText(userId: string, params: Record<string, string>) {
  const sid = params.MessageSid || params.SmsSid || null;
  const settings = await getOutreachSettings(userId);
  const phone = normalizePhone(params.From ?? "", settings.senderCountry) ?? (params.From ?? "").trim();
  if (!phone) return { stored: false, reason: "no sender" };
  if (sid) {
    const dup = await prisma.textMessage.findFirst({ where: { userId, providerSid: sid }, select: { id: true } });
    if (dup) return { stored: false, duplicate: true, id: dup.id };
  }
  const body = String(params.Body ?? "").slice(0, 5000);
  const contact = await prisma.contact.findFirst({ where: { userId, phone }, select: { id: true } });
  const row = await prisma.textMessage.create({
    data: { userId, contactId: contact?.id ?? null, direction: "INBOUND", phone, body, status: "received", providerSid: sid, sentAt: new Date() },
    select: { id: true },
  });

  const keyword = classifyKeyword(body);
  if (keyword === "stop") {
    await revokeConsent(userId, phone, { source: "reply_stop", evidence: `Replied "${body.trim().slice(0, 40)}" (${sid ?? "no sid"})` });
    await suppress(userId, { kind: "PHONE", value: phone, reason: "opt_out", rule: "sms_stop_keyword", matched: body.trim().slice(0, 40), sourceMessageId: row.id });
    // Drafts to this number can never go now; drop them so nobody approves one by habit.
    await prisma.textMessage.deleteMany({ where: { userId, phone, direction: "OUTBOUND", status: "draft" } });
    await emitEvent(userId, "opt_out.recorded", { channel: "sms", phone, contactId: contact?.id ?? null });
  }
  // START never re-grants consent by itself: it is stored like any other text
  // and a person decides (grant from the app, with the reply as evidence).
  return { stored: true, id: row.id, keyword };
}
