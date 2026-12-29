// The one interface every sending inbox implements (Gmail, Microsoft 365,
// SMTP/IMAP). The send engine calls send(); the inbox sync calls fetchSince().
// Implementations live beside this file and are picked by providerFor().

import type { Mailbox } from "@/generated/prisma/client";

export interface OutgoingMessage {
  /** Server-side dispatch reference for transports that verify the original request. */
  outboundId?: string;
  from: { email: string; name?: string | null };
  to: string;
  subject: string;
  /** Plain-text body. Providers send text/plain, plus a minimal HTML part only when a signature is set. */
  text: string;
  /** Optional HTML signature appended in the HTML part. */
  signatureHtml?: string | null;
  /** Threading: the provider message id we reply to, and the thread to stay in. */
  inReplyTo?: string | null;
  threadId?: string | null;
  /** Extra headers, e.g. List-Unsubscribe. */
  headers?: Record<string, string>;
}

export interface SendResult {
  providerMessageId: string;
  threadId?: string | null;
}

export interface FetchedMessage {
  providerMessageId: string;
  threadId?: string | null;
  inReplyTo?: string | null;
  from: string;
  to?: string | null;
  subject?: string | null;
  /** Plain text, decoded with the right charset. */
  text: string;
  receivedAt: Date;
  /** Provider attestation for this From domain. Raw MIME headers never set it. */
  senderDomainVerified?: boolean;
  /** Raw headers that matter for classification (Auto-Submitted, X-Autoreply, Content-Type report). */
  headers: Record<string, string>;
  direction: "INBOUND" | "OUTBOUND";
}

export interface FetchResult {
  messages: FetchedMessage[];
  /** Opaque cursor to store on Mailbox.syncCursor for the next call. */
  cursor: string | null;
  /** Saved an intermediate cursor. The provider still has pages to read. */
  more?: boolean;
  /** First window or lost continuity (for example, an expired history ID). */
  reset?: boolean;
  /** Optional conservative observation endpoint for an older bounded page. */
  through?: Date;
}

/** Thrown when a send's outcome is unknown (timeout after the request left). Never retried: the row becomes MAYBE_SENT. */
export class MaybeSentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MaybeSentError";
  }
}

export interface MailProvider {
  send(mailbox: Mailbox, msg: OutgoingMessage): Promise<SendResult>;
  /** Messages newer than the cursor (null = a first sync of the last 14 days, capped). */
  fetchSince(mailbox: Mailbox, cursor: string | null): Promise<FetchResult>;
  /** Cheap credential check for "Test connection". */
  verify(mailbox: Mailbox): Promise<{ ok: boolean; error?: string }>;
}
