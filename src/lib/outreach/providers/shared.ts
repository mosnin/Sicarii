// Pieces every mail provider shares: the RFC 5322 message builder, a fetch
// with a timeout that knows when a send's outcome became unknowable, sealed
// credential save-back for rotated OAuth tokens, and the signed OAuth state.
//
// Identity convention (all three providers): SendResult.providerMessageId and
// FetchedMessage.providerMessageId are the RFC 5322 Message-ID ("<...@...>")
// whenever the message has one, so an inbound reply's In-Reply-To matches the
// OutboundEmail it answers no matter which provider carried either message.

import { createHmac, randomBytes, randomUUID, timingSafeEqual, createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { sealJson, openJson } from "@/lib/outreach/secret-box";
import { OpError } from "@/lib/op-error";
import type { Mailbox } from "@/generated/prisma/client";
import { MaybeSentError, type OutgoingMessage } from "./types";

/** The provider refused our credentials (revoked grant, wrong password). The
 *  send engine marks the inbox ERROR with a reason the founder can see. */
export class MailAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MailAuthError";
  }
}

export interface OAuthCredentials {
  accessToken: string;
  refreshToken: string | null;
  /** Epoch ms when accessToken stops working. */
  expiresAt: number;
  scope?: string | null;
}

export interface SmtpCredentials {
  smtpHost: string;
  smtpPort: number;
  imapHost: string;
  imapPort: number;
  user: string;
  pass: string;
  secure: boolean;
}

export function readCredentials<T>(mailbox: Pick<Mailbox, "credentials">): T {
  return openJson<T>(mailbox.credentials);
}

/** Persist rotated credentials (sealed) and update the in-memory row. */
export async function saveCredentials(mailbox: Mailbox, creds: unknown): Promise<void> {
  const sealed = sealJson(creds);
  mailbox.credentials = sealed;
  await prisma.mailbox.update({ where: { id: mailbox.id }, data: { credentials: sealed } });
}

/* ------------------------------ fetch + timeouts ------------------------------ */

// Errors that happen before a single byte of the request could have reached
// the server: the message certainly did not go out.
const PRE_CONNECT_CODES = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "CERT_HAS_EXPIRED",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "UND_ERR_CONNECT_TIMEOUT",
]);

function errorCode(e: unknown): string | undefined {
  const err = e as { code?: string; cause?: { code?: string } } | null;
  return err?.cause?.code ?? err?.code;
}

/** fetch with a hard timeout. With `sending`, any failure that may have
 *  happened after the request left (timeout, reset socket) throws
 *  MaybeSentError so the row is never retried into a double send. */
export async function timedFetch(
  url: string,
  init: RequestInit = {},
  opts: { timeoutMs?: number; sending?: boolean } = {},
): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000) });
  } catch (e) {
    const code = errorCode(e);
    if (opts.sending && !(code && PRE_CONNECT_CODES.has(code))) {
      throw new MaybeSentError(`The send request did not come back (${code ?? (e as Error).name}). It may have gone out.`);
    }
    throw e;
  }
}

/* --------------------------------- MIME build --------------------------------- */

const CRLF = "\r\n";

/** Strip CR/LF so no header value can inject another header. */
export function headerSafe(v: string): string {
  return v.replace(/[\r\n]+/g, " ").trim();
}

function encodeWord(v: string): string {
  const safe = headerSafe(v);
  return /^[\x20-\x7e]*$/.test(safe) ? safe : `=?UTF-8?B?${Buffer.from(safe, "utf8").toString("base64")}?=`;
}

function formatAddress(email: string, name?: string | null): string {
  const addr = headerSafe(email);
  if (!name) return addr;
  const n = headerSafe(name).replace(/"/g, "'");
  return /^[\x20-\x7e]*$/.test(n) ? `"${n}" <${addr}>` : `${encodeWord(n)} <${addr}>`;
}

function base64Lines(s: string): string {
  return (Buffer.from(s, "utf8").toString("base64").match(/.{1,76}/g) ?? []).join(CRLF);
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function newMessageId(fromEmail: string): string {
  const domain = fromEmail.split("@")[1]?.replace(/[^a-z0-9.-]/gi, "") || "scalar.local";
  return `<${randomUUID()}@${domain}>`;
}

/** A complete RFC 5322 message: text/plain, or multipart/alternative with an
 *  HTML twin when a signature is set. */
export function buildMime(msg: OutgoingMessage, messageId: string, date = new Date()): string {
  const headers: string[] = [
    `From: ${formatAddress(msg.from.email, msg.from.name)}`,
    `To: ${headerSafe(msg.to)}`,
    `Subject: ${encodeWord(msg.subject)}`,
    `Date: ${date.toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: ${headerSafe(messageId)}`,
    "MIME-Version: 1.0",
  ];
  if (msg.inReplyTo) {
    headers.push(`In-Reply-To: ${headerSafe(msg.inReplyTo)}`, `References: ${headerSafe(msg.inReplyTo)}`);
  }
  for (const [k, v] of Object.entries(msg.headers ?? {})) {
    if (!/^[A-Za-z0-9-]+$/.test(k)) continue;
    headers.push(`${k}: ${headerSafe(v)}`);
  }

  const textPart = ["Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", base64Lines(msg.text)];
  if (!msg.signatureHtml) {
    return [...headers, ...textPart].join(CRLF) + CRLF;
  }
  const boundary = `scalar-${randomBytes(12).toString("hex")}`;
  const html = `<div>${escapeHtml(msg.text).replace(/\r?\n/g, "<br>")}</div><br>${msg.signatureHtml}`;
  return (
    [
      ...headers,
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      "",
      `--${boundary}`,
      ...textPart,
      `--${boundary}`,
      "Content-Type: text/html; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      "",
      base64Lines(html),
      `--${boundary}--`,
    ].join(CRLF) + CRLF
  );
}

/** Header lines worth keeping for classification (auto replies, bounces). */
export const KEPT_HEADERS = [
  "auto-submitted",
  "x-autoreply",
  "x-autorespond",
  "x-auto-response-suppress",
  "precedence",
  "content-type",
  "list-id",
  "list-unsubscribe",
  "x-failed-recipients",
  "return-path",
  "in-reply-to",
  "references",
];

export function keepHeaders(pairs: Iterable<[string, string]>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of pairs) {
    const key = k.toLowerCase();
    if (KEPT_HEADERS.includes(key) && out[key] === undefined) out[key] = v.slice(0, 1000);
  }
  return out;
}

/* ---------------------------- signed OAuth state ---------------------------- */

function stateSecret(): string {
  const s = process.env.MAIL_OAUTH_STATE_SECRET;
  if (!s || s.length < 16) throw new OpError("Inbox connection is not configured (MAIL_OAUTH_STATE_SECRET).", 501);
  return s;
}

function hmac(secret: string, data: string): string {
  return createHmac("sha256", secret).update(data).digest("base64url");
}

export interface OAuthState {
  u: string; // users.id the inbox belongs to
  n: string; // nonce, also stored in an httpOnly cookie
  p: "google" | "microsoft";
  t: number; // issued at, epoch ms
}

export function signState(state: OAuthState): string {
  const body = Buffer.from(JSON.stringify(state)).toString("base64url");
  return `${body}.${hmac(stateSecret(), `state:${body}`)}`;
}

/** Verify signature, age (15 min) and provider. Returns null on any mismatch. */
export function verifyState(raw: string | null, provider: OAuthState["p"], now = Date.now()): OAuthState | null {
  if (!raw) return null;
  const [body, sig] = raw.split(".");
  if (!body || !sig) return null;
  const want = Buffer.from(hmac(stateSecret(), `state:${body}`));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const s = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as OAuthState;
    if (s.p !== provider || typeof s.u !== "string" || typeof s.n !== "string") return null;
    if (!(now - s.t >= 0 && now - s.t < 15 * 60_000)) return null;
    return s;
  } catch {
    return null;
  }
}

export function newNonce(): string {
  return randomBytes(16).toString("base64url");
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

/** A keyed HMAC for other short signed tokens (unsubscribe links), domain
 *  separated from the OAuth state so one can never stand in for the other. */
export function signWith(purpose: string, data: string): string {
  return hmac(stateSecret(), `${purpose}:${data}`);
}

/** Cookies that bind an OAuth round trip to the browser that started it. */
export const MAIL_OAUTH_NONCE_COOKIE = "scalar_mail_oauth_nonce";
export const MAIL_OAUTH_PKCE_COOKIE = "scalar_mail_oauth_pkce";
export const MAIL_OAUTH_COOKIE_OPTIONS = { httpOnly: true, secure: true, sameSite: "lax" as const, path: "/api/mail-oauth", maxAge: 900 };

export function isStateSecretConfigured(): boolean {
  const s = process.env.MAIL_OAUTH_STATE_SECRET;
  return !!s && s.length >= 16;
}
