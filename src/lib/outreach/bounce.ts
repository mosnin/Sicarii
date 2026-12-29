// Bounce handling (Card 0020, gap row 19). Delivery status notifications are
// recognized without a model: a multipart/report content type, a mailer-daemon
// or postmaster sender, a DSN subject, or enhanced status codes. A hard bounce
// marks the address invalid, puts it on the never-email list, cancels every
// queued email to that contact and stops their sequences.

import { prisma } from "@/lib/prisma";
import { header } from "@/lib/outreach/auto-reply";
import { normalizeEmail } from "@/lib/outreach/suppression";
import { recordHardBounce } from "@/lib/outreach/suppression-operations";

export interface BounceInfo {
  hard: boolean;
  /** The address that failed, when it can be read from the report. */
  recipient: string | null;
  /** Enhanced status (5.1.1) or SMTP code (550) when present. */
  code: string | null;
  reason: string;
}

const DAEMON_RE = /^(?:mailer-daemon|postmaster|mail-delivery-subsystem|mailerdaemon|bounces?|mail-daemon|maildelivery)@/i;
const DSN_SUBJECT_RE =
  /delivery status notification|undeliver(?:able|ed)|returned mail|mail delivery (?:failed|failure|subsystem)|delivery (?:has )?failed|failure notice|delivery failure|message not delivered|could not be delivered|non remis|unzustellbar|no se pudo entregar|não entregue|mensagem não entregue|mancato recapito|לא נמסר/i;
const EMAIL_RE = /[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

const HARD_PHRASES =
  /failed permanently|does not exist|doesn't exist|user unknown|unknown user|no such (?:user|mailbox|recipient)|recipient address rejected|address rejected|mailbox unavailable|account (?:has been )?disabled|invalid (?:recipient|address|mailbox)|not found|address couldn't be found|no mailbox here/i;
const SOFT_PHRASES = /mailbox (?:is )?full|over quota|quota exceeded|temporar(?:y|ily)|try again later|deferred|greylist/i;

/** Read the failed recipient from the report, never guessing between several. */
export function failedRecipient(text: string, headers: Record<string, string> | null | undefined, ownAddresses: string[] = []): string | null {
  const x = header(headers, "x-failed-recipients");
  if (x) {
    const m = x.match(EMAIL_RE);
    if (m?.[0]) return normalizeEmail(m[0]);
  }
  const structured = text.match(/(?:final|original)-recipient:\s*(?:rfc822;)?\s*<?([^\s<>;]+@[^\s<>;]+)>?/i);
  if (structured?.[1]) return normalizeEmail(structured[1]);
  const phrased = text.match(
    /(?:message to|delivery to(?: the following recipients?)?(?: failed permanently)?:?|wasn't delivered to|was not delivered to|couldn't be delivered to|could not be delivered to|undeliverable to|the following address(?:es)? had permanent fatal errors|recipient:)\s*<?([a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,})>?/i,
  );
  if (phrased?.[1]) return normalizeEmail(phrased[1]);
  // Last resort: a single distinct address that is not ours or a daemon.
  const own = new Set(ownAddresses.map(normalizeEmail));
  const candidates = [...new Set((text.match(EMAIL_RE) ?? []).map(normalizeEmail))].filter(
    (a) => !own.has(a) && !DAEMON_RE.test(a) && !/^(?:no-?reply|support|help)@/.test(a),
  );
  return candidates.length === 1 ? candidates[0] : null;
}

/** Recognize a delivery failure report. Returns null for ordinary mail. */
export function parseBounce(input: {
  from: string;
  subject?: string | null;
  text?: string | null;
  headers?: Record<string, string> | null;
  ownAddresses?: string[];
}): BounceInfo | null {
  const text = input.text ?? "";
  const subject = input.subject ?? "";
  const contentType = header(input.headers, "content-type") ?? "";
  const isReport = /multipart\/report/i.test(contentType) && /delivery-status/i.test(contentType);
  const fromDaemon = DAEMON_RE.test(normalizeEmail(input.from));
  const dsnSubject = DSN_SUBJECT_RE.test(subject);
  const enhanced = text.match(/\b([245]\.\d{1,3}\.\d{1,3})\b/);
  const smtp = text.match(/\b([45]\d\d)[ -](?:[245]\.\d{1,3}\.\d{1,3}|[a-z])/i);
  const hasStatus = /\bstatus:\s*[245]\.\d/i.test(text) || /diagnostic-code:/i.test(text);

  if (!(isReport || fromDaemon || (dsnSubject && (enhanced || smtp || hasStatus)))) return null;

  const code = enhanced?.[1] ?? smtp?.[1] ?? null;
  const statusLine = text.match(/\bstatus:\s*([245]\.\d{1,3}\.\d{1,3})/i)?.[1] ?? code;
  let hard: boolean;
  if (statusLine?.startsWith("4") || SOFT_PHRASES.test(text) || statusLine === "5.2.2") hard = false;
  else if (statusLine?.startsWith("5") || HARD_PHRASES.test(text)) hard = true;
  else hard = false;

  return {
    hard,
    recipient: failedRecipient(text, input.headers, input.ownAddresses),
    code: statusLine ?? null,
    reason: hard ? `Hard bounce${statusLine ? ` (${statusLine})` : ""}` : `Soft or unclear bounce${statusLine ? ` (${statusLine})` : ""}`,
  };
}

/**
 * Apply a bounce for one tenant. Only a hard bounce with a readable recipient
 * changes anything, and only for contacts whose address is exactly that one
 * (never a near match). Returns how many contacts were marked invalid.
 */
export async function applyBounce(userId: string, info: BounceInfo, sourceMessageId: string): Promise<{ contactsMarked: number }> {
  if (!info.hard || !info.recipient) return { contactsMarked: 0 };
  const recipient = normalizeEmail(info.recipient);
  const contacts = await prisma.contact.findMany({
    where: { userId, email: { equals: recipient, mode: "insensitive" } },
    select: { id: true },
  });
  await recordHardBounce(userId, {
    email: recipient,
    contactIds: contacts.map((c) => c.id),
    code: info.code,
    sourceMessageId,
  });
  return { contactsMarked: contacts.length };
}
