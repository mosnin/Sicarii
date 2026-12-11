// Gmail over the REST API with OAuth 2.0 (web server flow), no googleapis
// dependency. Sends raw RFC 5322 (base64url) so we own Message-ID, threading
// and List-Unsubscribe headers. Reads incrementally from a historyId cursor.

import { simpleParser } from "mailparser";
import type { Mailbox } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import type { FetchedMessage, FetchResult, MailProvider, OutgoingMessage, SendResult } from "./types";
import {
  MailAuthError,
  buildMime,
  keepHeaders,
  newMessageId,
  readCredentials,
  saveCredentials,
  timedFetch,
  type OAuthCredentials,
} from "./shared";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
const API = "https://gmail.googleapis.com/gmail/v1/users/me";

export const GMAIL_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/gmail.readonly",
];

const FIRST_SYNC_CAP = 200;
const INCREMENTAL_CAP = 500;

export function googleConfig(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env.GOOGLE_MAIL_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_MAIL_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

function requireConfig() {
  const c = googleConfig();
  if (!c) throw new OpError("Gmail is not configured (GOOGLE_MAIL_CLIENT_ID / GOOGLE_MAIL_CLIENT_SECRET).", 501);
  return c;
}

export function googleAuthUrl(state: string, redirectUri: string): string {
  const { clientId } = requireConfig();
  const q = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: GMAIL_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  return `${AUTH_URL}?${q.toString()}`;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

async function tokenRequest(body: Record<string, string>): Promise<TokenResponse> {
  const res = await timedFetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  });
  const json = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok || !json.access_token) {
    if (json.error === "invalid_grant" || res.status === 401) {
      throw new MailAuthError("Google refused the saved sign-in. Reconnect this inbox.");
    }
    throw new Error(`Google token request failed (${res.status} ${json.error ?? ""})`);
  }
  return json;
}

/** Code -> tokens + the address the grant belongs to. */
export async function googleExchangeCode(code: string, redirectUri: string): Promise<{ creds: OAuthCredentials; email: string }> {
  const { clientId, clientSecret } = requireConfig();
  const t = await tokenRequest({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: "authorization_code" });
  const creds: OAuthCredentials = {
    accessToken: t.access_token!,
    refreshToken: t.refresh_token ?? null,
    expiresAt: Date.now() + (t.expires_in ?? 3600) * 1000,
    scope: t.scope ?? null,
  };
  const res = await timedFetch(USERINFO_URL, { headers: { Authorization: `Bearer ${creds.accessToken}` } });
  const info = (await res.json().catch(() => ({}))) as { email?: string; email_verified?: boolean };
  if (!res.ok || !info.email) throw new OpError("Could not read the Google account's address.", 502);
  return { creds, email: info.email.toLowerCase() };
}

async function accessToken(mailbox: Mailbox, force = false): Promise<string> {
  const creds = readCredentials<OAuthCredentials>(mailbox);
  if (!force && creds.expiresAt - 60_000 > Date.now()) return creds.accessToken;
  if (!creds.refreshToken) throw new MailAuthError("This Gmail inbox has no refresh token. Reconnect it.");
  const { clientId, clientSecret } = requireConfig();
  const t = await tokenRequest({ refresh_token: creds.refreshToken, client_id: clientId, client_secret: clientSecret, grant_type: "refresh_token" });
  const next: OAuthCredentials = {
    accessToken: t.access_token!,
    // Google usually keeps the refresh token; save a rotated one when it sends one.
    refreshToken: t.refresh_token ?? creds.refreshToken,
    expiresAt: Date.now() + (t.expires_in ?? 3600) * 1000,
    scope: t.scope ?? creds.scope ?? null,
  };
  await saveCredentials(mailbox, next);
  return next.accessToken;
}

async function gmail(mailbox: Mailbox, path: string, init: RequestInit = {}, sending = false): Promise<Response> {
  const call = async (force: boolean) =>
    timedFetch(
      `${API}${path}`,
      { ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${await accessToken(mailbox, force)}` } },
      { sending, timeoutMs: sending ? 30_000 : 20_000 },
    );
  let res = await call(false);
  if (res.status === 401) res = await call(true);
  if (res.status === 401 || res.status === 403) {
    const detail = await res.text().catch(() => "");
    throw new MailAuthError(`Gmail refused access (${res.status}). Reconnect this inbox. ${detail.slice(0, 200)}`);
  }
  return res;
}

async function gmailJson<T>(mailbox: Mailbox, path: string): Promise<T> {
  const res = await gmail(mailbox, path);
  if (!res.ok) throw new Error(`Gmail ${path.split("?")[0]} failed (${res.status})`);
  return (await res.json()) as T;
}

interface RawMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  internalDate?: string;
  raw?: string;
}

async function decode(mailbox: Mailbox, id: string): Promise<FetchedMessage | null> {
  const res = await gmail(mailbox, `/messages/${encodeURIComponent(id)}?format=raw`);
  if (res.status === 404) return null; // deleted between list and get
  if (!res.ok) throw new Error(`Gmail message get failed (${res.status})`);
  const m = (await res.json()) as RawMessage;
  const labels = m.labelIds ?? [];
  if (labels.includes("DRAFT") || labels.includes("SPAM") || labels.includes("TRASH") || !m.raw) return null;
  const parsed = await simpleParser(Buffer.from(m.raw, "base64url"));
  const from = parsed.from?.value?.[0]?.address?.toLowerCase() ?? "";
  const toList = Array.isArray(parsed.to) ? parsed.to : parsed.to ? [parsed.to] : [];
  const to = toList.flatMap((a) => a.value.map((v) => v.address)).filter(Boolean).join(", ") || null;
  const outbound = labels.includes("SENT") || from === mailbox.email.toLowerCase();
  return {
    providerMessageId: parsed.messageId ?? m.id,
    threadId: m.threadId,
    inReplyTo: parsed.inReplyTo ?? null,
    from,
    to,
    subject: parsed.subject ?? null,
    text: parsed.text ?? (typeof parsed.html === "string" ? parsed.html.replace(/<[^>]+>/g, " ") : ""),
    receivedAt: m.internalDate ? new Date(Number(m.internalDate)) : parsed.date ?? new Date(),
    headers: keepHeaders(parsed.headerLines.map((h) => [h.key, h.line.slice(h.line.indexOf(":") + 1).trim()] as [string, string])),
    direction: outbound ? "OUTBOUND" : "INBOUND",
  };
}

async function decodeAll(mailbox: Mailbox, ids: string[]): Promise<FetchedMessage[]> {
  const out: FetchedMessage[] = [];
  for (let i = 0; i < ids.length; i += 10) {
    const batch = await Promise.all(ids.slice(i, i + 10).map((id) => decode(mailbox, id)));
    for (const m of batch) if (m) out.push(m);
  }
  return out;
}

async function firstSync(mailbox: Mailbox): Promise<FetchResult> {
  const profile = await gmailJson<{ historyId: string }>(mailbox, "/profile");
  const ids: string[] = [];
  let pageToken: string | undefined;
  do {
    const q = new URLSearchParams({ q: "newer_than:14d -in:chats", maxResults: "100" });
    if (pageToken) q.set("pageToken", pageToken);
    const page = await gmailJson<{ messages?: { id: string }[]; nextPageToken?: string }>(mailbox, `/messages?${q}`);
    for (const m of page.messages ?? []) ids.push(m.id);
    pageToken = page.nextPageToken;
  } while (pageToken && ids.length < FIRST_SYNC_CAP);
  return { messages: await decodeAll(mailbox, ids.slice(0, FIRST_SYNC_CAP)), cursor: profile.historyId };
}

export const gmailProvider: MailProvider = {
  async send(mailbox: Mailbox, msg: OutgoingMessage): Promise<SendResult> {
    const messageId = newMessageId(msg.from.email);
    const raw = Buffer.from(buildMime(msg, messageId), "utf8").toString("base64url");
    const res = await gmail(
      mailbox,
      "/messages/send",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ raw, ...(msg.threadId ? { threadId: msg.threadId } : {}) }) },
      true,
    );
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`Gmail send failed (${res.status}): ${detail.slice(0, 300)}`);
    }
    const sent = (await res.json()) as { id: string; threadId?: string };
    return { providerMessageId: messageId, threadId: sent.threadId ?? null };
  },

  async fetchSince(mailbox: Mailbox, cursor: string | null): Promise<FetchResult> {
    if (!cursor) return firstSync(mailbox);
    const ids = new Set<string>();
    let pageToken: string | undefined;
    let historyId = cursor;
    do {
      const q = new URLSearchParams({ startHistoryId: cursor, historyTypes: "messageAdded", maxResults: "500" });
      if (pageToken) q.set("pageToken", pageToken);
      const res = await gmail(mailbox, `/history?${q}`);
      // A historyId older than about a week is gone: start over from a fresh window.
      if (res.status === 404) return firstSync(mailbox);
      if (!res.ok) throw new Error(`Gmail history failed (${res.status})`);
      const page = (await res.json()) as {
        history?: { messagesAdded?: { message: { id: string } }[] }[];
        historyId?: string;
        nextPageToken?: string;
      };
      for (const h of page.history ?? []) for (const a of h.messagesAdded ?? []) ids.add(a.message.id);
      if (page.historyId) historyId = page.historyId;
      pageToken = page.nextPageToken;
    } while (pageToken && ids.size < INCREMENTAL_CAP);
    return { messages: await decodeAll(mailbox, [...ids].slice(0, INCREMENTAL_CAP)), cursor: historyId };
  },

  async verify(mailbox: Mailbox) {
    try {
      const res = await gmail(mailbox, "/profile");
      return res.ok ? { ok: true } : { ok: false, error: `Gmail answered ${res.status}` };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  },
};
