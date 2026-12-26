// Consent-first texting (Card 0020, gap row 48). A text to a number may be
// drafted or sent only when all of these hold:
//   1. the newest ConsentRecord for (phone, sms) is "granted" (so no revoke came after it),
//   2. the number is not on the never-contact list (Suppression PHONE),
//   3. it is not quiet hours (21:00 to 08:00) in the recipient's time zone.
// Consent records are append-only: a grant needs a source and evidence (a form,
// a manual note, an import); a STOP reply appends a revoke. Nothing here ever
// re-grants on its own; only a person can, from the app.

import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { getOutreachSettings } from "@/lib/outreach/settings";

export const CHANNEL = "sms";
export const QUIET_START_HOUR = 21;
export const QUIET_END_HOUR = 8;
export const GRANT_SOURCES = ["form", "manual", "import"] as const;
export type GrantSource = (typeof GRANT_SOURCES)[number];

/* ------------------------------- Pure parts ------------------------------ */

/**
 * Normalize a phone number to E.164 ("+15551234567"). A bare 10 digit number is
 * read as North American only when the sender is in the US or Canada; anything
 * else without a leading + or country code is refused rather than guessed.
 */
export function normalizePhone(raw: string, senderCountry = "US"): string | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const plus = s.startsWith("+") || s.startsWith("00");
  let digits = s.replace(/\D/g, "");
  if (s.startsWith("00")) digits = digits.slice(2);
  if (!plus) {
    const nanp = senderCountry === "US" || senderCountry === "CA";
    if (nanp && digits.length === 10) digits = `1${digits}`;
    else if (!(nanp && digits.length === 11 && digits.startsWith("1"))) return null;
  }
  if (digits.length < 8 || digits.length > 15 || digits.startsWith("0")) return null;
  return `+${digits}`;
}

/** The recipient's local hour (0..23) in an IANA zone, or null for an unknown zone. */
export function localHour(now: Date, timeZone: string): number | null {
  try {
    const h = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hourCycle: "h23" }).format(now);
    const n = Number(h);
    return Number.isFinite(n) ? n % 24 : null;
  } catch {
    return null;
  }
}

export function isQuietHour(hour: number): boolean {
  return hour >= QUIET_START_HOUR || hour < QUIET_END_HOUR;
}

export interface ConsentRow {
  state: string;
  createdAt: Date;
}

/** The newest record wins; on an exact timestamp tie a revoke beats a grant. */
export function latestConsent<T extends ConsentRow>(records: T[]): T | null {
  let best: T | null = null;
  for (const r of records) {
    if (!best) best = r;
    else if (r.createdAt.getTime() > best.createdAt.getTime()) best = r;
    else if (r.createdAt.getTime() === best.createdAt.getTime() && r.state === "revoked") best = r;
  }
  return best;
}

export type ConsentBlock = "no_consent" | "consent_revoked" | "suppressed" | "quiet_hours" | "unknown_timezone";

export interface ConsentDecision {
  allowed: boolean;
  blocks: { code: ConsentBlock; message: string }[];
  consent: "granted" | "revoked" | "none";
  timeZone: string;
  localHour: number | null;
}

export function evaluateConsent(input: {
  records: ConsentRow[];
  suppressed: boolean;
  now: Date;
  timeZone: string;
}): ConsentDecision {
  const blocks: ConsentDecision["blocks"] = [];
  const latest = latestConsent(input.records);
  const consent = latest ? (latest.state === "granted" ? "granted" : "revoked") : "none";
  if (consent === "none") blocks.push({ code: "no_consent", message: "There is no recorded consent to text this number." });
  if (consent === "revoked") blocks.push({ code: "consent_revoked", message: "This person withdrew consent to texts." });
  if (input.suppressed) blocks.push({ code: "suppressed", message: "This number is on the never-contact list." });
  const hour = localHour(input.now, input.timeZone);
  if (hour === null) blocks.push({ code: "unknown_timezone", message: `Unknown time zone "${input.timeZone}", so quiet hours cannot be checked.` });
  else if (isQuietHour(hour))
    blocks.push({ code: "quiet_hours", message: `It is ${hour}:00 for the recipient (${input.timeZone}). Texts wait until after 08:00 and stop at 21:00.` });
  return { allowed: blocks.length === 0, blocks, consent, timeZone: input.timeZone, localHour: hour };
}

/* --------------------------------- Data ---------------------------------- */

export async function requirePhone(userId: string, raw: string): Promise<string> {
  const s = await getOutreachSettings(userId);
  const phone = normalizePhone(raw, s.senderCountry);
  if (!phone) throw new OpError("That does not look like a phone number. Use the international format, like +15551234567.", 400);
  return phone;
}

/** Which zone quiet hours use: the contact's, then its company's, then the workspace default. */
async function recipientZone(userId: string, phone: string, contactId?: string | null): Promise<string> {
  const settings = await getOutreachSettings(userId);
  const contact = contactId
    ? await prisma.contact.findFirst({ where: { id: contactId, userId }, select: { timezone: true, entity: { select: { timezone: true } } } })
    : await prisma.contact.findFirst({ where: { userId, phone }, select: { timezone: true, entity: { select: { timezone: true } } } });
  return contact?.timezone || contact?.entity?.timezone || settings.defaultTimezone;
}

export async function isPhoneSuppressed(userId: string, phone: string): Promise<boolean> {
  const hit = await prisma.suppression.findFirst({ where: { userId, kind: "PHONE", value: phone, undoneAt: null }, select: { id: true } });
  return !!hit;
}

export async function consentHistory(userId: string, phone: string) {
  return prisma.consentRecord.findMany({
    where: { userId, phone, channel: CHANNEL },
    select: { id: true, state: true, source: true, evidence: true, createdAt: true },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
}

/** The full gate for one number, right now. */
export async function checkTextConsent(
  userId: string,
  rawPhone: string,
  opts: { contactId?: string | null; now?: Date } = {},
): Promise<ConsentDecision & { phone: string }> {
  const phone = await requirePhone(userId, rawPhone);
  const [records, suppressed, timeZone] = await Promise.all([
    prisma.consentRecord.findMany({
      where: { userId, phone, channel: CHANNEL },
      select: { state: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: 20,
    }),
    isPhoneSuppressed(userId, phone),
    recipientZone(userId, phone, opts.contactId),
  ]);
  return { phone, ...evaluateConsent({ records, suppressed, now: opts.now ?? new Date(), timeZone }) };
}

/** Throw a clear 409 naming every reason the gate is closed. */
export async function assertTextAllowed(userId: string, rawPhone: string, opts: { contactId?: string | null; now?: Date } = {}) {
  const d = await checkTextConsent(userId, rawPhone, opts);
  if (!d.allowed) throw new OpError(`Texting is blocked: ${d.blocks.map((b) => b.message).join(" ")}`, 409);
  return d;
}

/** Record consent (human only: REST). Evidence is required so every grant can be shown later. */
export async function grantConsent(userId: string, input: { phone: string; source: GrantSource; evidence: string }) {
  if (!GRANT_SOURCES.includes(input.source)) throw new OpError(`Consent source must be one of ${GRANT_SOURCES.join(", ")}`, 400);
  const evidence = input.evidence?.trim();
  if (!evidence) throw new OpError("Say where the consent came from (the form, the conversation, the import file).", 400);
  const phone = await requirePhone(userId, input.phone);
  if (await isPhoneSuppressed(userId, phone)) {
    throw new OpError("This number is on the never-contact list. Remove it there first if the person asked to hear from you again.", 409);
  }
  return prisma.consentRecord.create({
    data: { userId, phone, channel: CHANNEL, state: "granted", source: input.source, evidence: evidence.slice(0, 4000) },
    select: { id: true, phone: true, state: true, source: true, evidence: true, createdAt: true },
  });
}

/** Append a revoke. Used by STOP replies (source reply_stop) and by a person (manual). */
export async function revokeConsent(userId: string, phone: string, input: { source: "reply_stop" | "manual"; evidence?: string | null }) {
  return prisma.consentRecord.create({
    data: { userId, phone, channel: CHANNEL, state: "revoked", source: input.source, evidence: input.evidence?.slice(0, 4000) ?? null },
    select: { id: true, phone: true, state: true, source: true, evidence: true, createdAt: true },
  });
}
