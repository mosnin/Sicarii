// Any mailbox reachable over SMTP (send) and IMAP (read): nodemailer for the
// send, imapflow for the read by UID cursor. Credentials are sealed JSON
// { smtpHost, smtpPort, imapHost, imapPort, user, pass, secure }.

import nodemailer from "nodemailer";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import type { Mailbox } from "@/generated/prisma/client";
import { isBlockedHost } from "@/lib/ssrf";
import { OpError } from "@/lib/op-error";
import { MaybeSentError, type FetchedMessage, type FetchResult, type MailProvider, type OutgoingMessage, type SendResult } from "./types";
import { MailAuthError, buildMime, keepHeaders, newMessageId, readCredentials, type SmtpCredentials } from "./shared";

const FIRST_SYNC_CAP = 200;
const INCREMENTAL_CAP = 500;

/** Refuse internal hosts: a tenant must not point our workers at private services. */
export function assertPublicMailHost(host: string): void {
  if (!host || isBlockedHost(host)) throw new OpError(`Mail server "${host}" is not a public host.`, 400);
}

function transport(c: SmtpCredentials) {
  assertPublicMailHost(c.smtpHost);
  const implicitTls = c.smtpPort === 465 || c.secure;
  return nodemailer.createTransport({
    host: c.smtpHost,
    port: c.smtpPort,
    // Implicit TLS on 465 (or when asked); STARTTLS required otherwise.
    secure: implicitTls,
    requireTLS: !implicitTls,
    auth: { user: c.user, pass: c.pass },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
}

function imap(c: SmtpCredentials) {
  assertPublicMailHost(c.imapHost);
  return new ImapFlow({
    host: c.imapHost,
    port: c.imapPort,
    secure: c.imapPort === 993 ? true : c.secure,
    auth: { user: c.user, pass: c.pass },
    logger: false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
  });
}

// SMTP stages before DATA: a failure there means the server never got the message.
const PRE_DATA_COMMANDS = new Set(["CONN", "EHLO", "HELO", "STARTTLS", "AUTH PLAIN", "AUTH LOGIN", "AUTH XOAUTH2", "AUTH CRAM-MD5", "MAIL FROM", "RCPT TO"]);

function classifySendError(e: unknown): Error {
  const err = e as { code?: string; command?: string; responseCode?: number; message?: string };
  if (err.code === "EAUTH") return new MailAuthError("The mail server refused the username or password.");
  const ambiguous = (err.code === "ETIMEDOUT" || err.code === "ESOCKET" || err.code === "ECONNRESET") && !(err.command && PRE_DATA_COMMANDS.has(err.command.toUpperCase()));
  if (ambiguous && err.command) return new MaybeSentError(`The mail server stopped answering during ${err.command}. The email may have gone out.`);
  return e instanceof Error ? e : new Error(String(err.message ?? e));
}

/** Check SMTP login and IMAP login with the given credentials (used before saving). */
export async function verifySmtpCredentials(c: SmtpCredentials): Promise<{ ok: boolean; error?: string }> {
  try {
    await transport(c).verify();
  } catch (e) {
    return { ok: false, error: `SMTP: ${(e as Error).message}` };
  }
  const client = imap(c);
  try {
    await client.connect();
    await client.logout();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: `IMAP: ${(e as Error).message}` };
  }
}

interface UidCursor {
  v: string; // UIDVALIDITY
  uid: number;
}

export const smtpProvider: MailProvider = {
  async send(mailbox: Mailbox, msg: OutgoingMessage): Promise<SendResult> {
    const c = readCredentials<SmtpCredentials>(mailbox);
    const messageId = newMessageId(msg.from.email);
    const raw = buildMime(msg, messageId);
    try {
      await transport(c).sendMail({ envelope: { from: msg.from.email, to: [msg.to] }, raw });
    } catch (e) {
      throw classifySendError(e);
    }
    return { providerMessageId: messageId, threadId: msg.threadId ?? null };
  },

  async fetchSince(mailbox: Mailbox, cursor: string | null): Promise<FetchResult> {
    const c = readCredentials<SmtpCredentials>(mailbox);
    const client = imap(c);
    try {
      await client.connect();
    } catch (e) {
      const m = (e as { authenticationFailed?: boolean; message?: string });
      if (m.authenticationFailed) throw new MailAuthError("The IMAP server refused the username or password.");
      throw e;
    }
    const lock = await client.getMailboxLock("INBOX");
    try {
      const box = client.mailbox;
      const validity = box ? String(box.uidValidity) : "0";
      let prev: UidCursor | null = null;
      try {
        prev = cursor ? (JSON.parse(cursor) as UidCursor) : null;
      } catch {
        prev = null;
      }
      const previous = prev && prev.v === validity && Number.isSafeInteger(prev.uid) && prev.uid>=0 ? prev:null;
      const found=previous
        ? await client.search({uid:`${previous.uid+1}:*`},{uid:true})
        : await client.search({since:new Date(Date.now()-14*86_400_000)},{uid:true});
      if(!found)throw new Error("IMAP could not list messages.");
      const ordered=[...new Set(found)].filter(uid=>uid>(previous?.uid??0)).sort((a,b)=>a-b);
      const uids=ordered.slice(0,previous ? INCREMENTAL_CAP : FIRST_SYNC_CAP);
      const pending=new Set(uids);
      const messages: FetchedMessage[] = [];
      let maxUid = previous?.uid ?? 0;
      if (uids.length) {
        for await (const m of client.fetch(uids.join(","), { uid: true, source: true, internalDate: true }, { uid: true })) {
          if (!m.source || !pending.delete(m.uid))throw new Error("Incomplete IMAP message batch.");
          maxUid = Math.max(maxUid, m.uid);
          const parsed = await simpleParser(m.source);
          const from = parsed.from?.value?.[0]?.address?.toLowerCase() ?? "";
          const toList = Array.isArray(parsed.to) ? parsed.to : parsed.to ? [parsed.to] : [];
          messages.push({
            providerMessageId: parsed.messageId ?? `imap:${validity}:${m.uid}`,
            threadId: null,
            inReplyTo: parsed.inReplyTo ?? null,
            from,
            to: toList.flatMap((a) => a.value.map((v) => v.address)).filter(Boolean).join(", ") || null,
            subject: parsed.subject ?? null,
            text: parsed.text ?? (typeof parsed.html === "string" ? parsed.html.replace(/<[^>]+>/g, " ") : ""),
            receivedAt: m.internalDate ? new Date(m.internalDate) : parsed.date ?? new Date(),
            headers: keepHeaders(parsed.headerLines.map((h) => [h.key, h.line.slice(h.line.indexOf(":") + 1).trim()] as [string, string])),
            direction: from === mailbox.email.toLowerCase() ? "OUTBOUND" : "INBOUND",
          });
        }
      }
      if(pending.size) throw new Error("IMAP did not return the full batch.");
      const next: UidCursor = { v: validity, uid: maxUid };
      return { messages, cursor: JSON.stringify(next), more:ordered.length>uids.length,reset:!previous };
    } finally {
      lock.release();
      await client.logout().catch(() => null);
    }
  },

  async verify(mailbox: Mailbox) {
    return verifySmtpCredentials(readCredentials<SmtpCredentials>(mailbox));
  },
};
