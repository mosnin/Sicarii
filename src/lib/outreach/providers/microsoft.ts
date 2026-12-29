// Microsoft 365 / Outlook over Microsoft Graph with OAuth 2.0 + PKCE.
// Sends by creating a draft from our own MIME (so Message-ID, In-Reply-To and
// List-Unsubscribe survive, which Graph's JSON message shape cannot carry) and
// then sending that draft. Reads Inbox and Sent Items through delta queries,
// so the copies of what we sent sync too.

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

const GRAPH = "https://graph.microsoft.com/v1.0";

export const MICROSOFT_SCOPES = [
  "openid",
  "email",
  "offline_access",
  "https://graph.microsoft.com/User.Read",
  "https://graph.microsoft.com/Mail.Send",
  "https://graph.microsoft.com/Mail.Read",
];

const FIRST_SYNC_CAP = 200;
const PAGE_CAP = 400;

export function microsoftConfig(): { clientId: string; clientSecret: string; tenant: string } | null {
  const clientId = process.env.MICROSOFT_MAIL_CLIENT_ID?.trim();
  const clientSecret = process.env.MICROSOFT_MAIL_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  const tenant = (process.env.MICROSOFT_MAIL_TENANT?.trim() || "common").replace(/[^a-zA-Z0-9.-]/g, "");
  return { clientId, clientSecret, tenant };
}

function requireConfig() {
  const c = microsoftConfig();
  if (!c) throw new OpError("Microsoft 365 is not configured (MICROSOFT_MAIL_CLIENT_ID / MICROSOFT_MAIL_CLIENT_SECRET).", 501);
  return c;
}

const authority = (tenant: string) => `https://login.microsoftonline.com/${tenant}/oauth2/v2.0`;

export function microsoftAuthUrl(state: string, redirectUri: string, codeChallenge: string): string {
  const { clientId, tenant } = requireConfig();
  const q = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: redirectUri,
    response_mode: "query",
    scope: MICROSOFT_SCOPES.join(" "),
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return `${authority(tenant)}/authorize?${q.toString()}`;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
}

async function tokenRequest(body: Record<string, string>): Promise<TokenResponse> {
  const { clientId, clientSecret, tenant } = requireConfig();
  const res = await timedFetch(`${authority(tenant)}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, scope: MICROSOFT_SCOPES.join(" "), ...body }).toString(),
  });
  const json = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok || !json.access_token) {
    if (json.error === "invalid_grant" || json.error === "interaction_required" || res.status === 401) {
      throw new MailAuthError("Microsoft refused the saved sign-in. Reconnect this inbox.");
    }
    throw new Error(`Microsoft token request failed (${res.status} ${json.error ?? ""})`);
  }
  return json;
}

function toCreds(t: TokenResponse, previousRefresh: string | null = null): OAuthCredentials {
  return {
    accessToken: t.access_token!,
    // Microsoft rotates refresh tokens: always keep the newest one.
    refreshToken: t.refresh_token ?? previousRefresh,
    expiresAt: Date.now() + (t.expires_in ?? 3600) * 1000,
    scope: t.scope ?? null,
  };
}

export async function microsoftExchangeCode(
  code: string,
  redirectUri: string,
  codeVerifier: string,
): Promise<{ creds: OAuthCredentials; email: string; displayName: string | null }> {
  const t = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: codeVerifier });
  const creds = toCreds(t);
  const res = await timedFetch(`${GRAPH}/me?$select=mail,userPrincipalName,displayName`, { headers: { Authorization: `Bearer ${creds.accessToken}` } });
  const me = (await res.json().catch(() => ({}))) as { mail?: string | null; userPrincipalName?: string; displayName?: string };
  const email = (me.mail || me.userPrincipalName || "").toLowerCase();
  if (!res.ok || !email.includes("@")) throw new OpError("Could not read the Microsoft account's address.", 502);
  return { creds, email, displayName: me.displayName ?? null };
}

async function accessToken(mailbox: Mailbox, force = false): Promise<string> {
  const creds = readCredentials<OAuthCredentials>(mailbox);
  if (!force && creds.expiresAt - 60_000 > Date.now()) return creds.accessToken;
  if (!creds.refreshToken) throw new MailAuthError("This Microsoft inbox has no refresh token. Reconnect it.");
  const t = await tokenRequest({ grant_type: "refresh_token", refresh_token: creds.refreshToken });
  const next = toCreds(t, creds.refreshToken);
  await saveCredentials(mailbox, next);
  return next.accessToken;
}

async function graph(
  mailbox: Mailbox,
  urlOrPath: string,
  init: RequestInit = {},
  opts: { sending?: boolean; prefer?: string[] } = {},
): Promise<Response> {
  const url = urlOrPath.startsWith("https://") ? urlOrPath : `${GRAPH}${urlOrPath}`;
  // nextLink / deltaLink come back from Graph; never follow a link elsewhere with our token.
  if (!url.startsWith(`${GRAPH}/`)) throw new Error("Refusing to call a non-Graph URL with an inbox token");
  const call = async (force: boolean) =>
    timedFetch(
      url,
      {
        ...init,
        headers: {
          ...(init.headers ?? {}),
          Authorization: `Bearer ${await accessToken(mailbox, force)}`,
          ...(opts.prefer?.length ? { Prefer: opts.prefer.join(", ") } : {}),
        },
      },
      { sending: opts.sending, timeoutMs: opts.sending ? 30_000 : 20_000 },
    );
  let res = await call(false);
  if (res.status === 401) res = await call(true);
  if (res.status === 401 || res.status === 403) {
    throw new MailAuthError(`Microsoft refused access (${res.status}). Reconnect this inbox.`);
  }
  return res;
}

interface GraphMessage {
  id: string;
  internetMessageId?: string;
  conversationId?: string;
  subject?: string | null;
  from?: { emailAddress?: { address?: string } };
  toRecipients?: { emailAddress?: { address?: string } }[];
  body?: { contentType?: string; content?: string };
  receivedDateTime?: string;
  sentDateTime?: string;
  "@removed"?: unknown;
}

type Folder = "inbox" | "sentitems";
type DeltaCursor = Partial<Record<Folder, string>>;

function firstDeltaUrl(folder: Folder): string {
  const since = new Date(Date.now() - 14 * 86_400_000).toISOString();
  const q = new URLSearchParams({
    $select: "id,internetMessageId,conversationId,subject,from,toRecipients,body,receivedDateTime,sentDateTime",
    $filter: `receivedDateTime ge ${since}`,
  });
  return `${GRAPH}/me/mailFolders/${folder}/messages/delta?${q.toString()}`;
}

async function inboundHeaders(mailbox: Mailbox, id: string): Promise<Record<string, string> | null> {
  const res = await graph(mailbox, `/me/messages/${encodeURIComponent(id)}?$select=internetMessageHeaders`);
  if (res.status===404) return null;
  if (!res.ok) throw new Error("Graph could not retrieve the message headers.");
  const j = (await res.json()) as { internetMessageHeaders?: { name: string; value: string }[] };
  return keepHeaders((j.internetMessageHeaders ?? []).map((h) => [h.name, h.value] as [string, string]));
}

async function syncFolder(
  mailbox: Mailbox,
  folder: Folder,
  start: string | undefined,
): Promise<{ messages: FetchedMessage[]; cursor: string | undefined; more:boolean; reset:boolean }> {
  let url: string | undefined = start ?? firstDeltaUrl(folder);
  const raw: GraphMessage[] = [];
  let cursor = start;
  let more=false;
  let pages=0;
  while (url) {
    pages++;
    const res = await graph(mailbox, url, {}, { prefer: ['outlook.body-content-type="text"', "odata.maxpagesize=50"] });
    // An expired delta token: start this folder over from a fresh window.
    if (res.status === 410 && start) return syncFolder(mailbox, folder, undefined);
    if (!res.ok) throw new Error(`Graph ${folder} delta failed (${res.status})`);
    const page = (await res.json()) as { value?: GraphMessage[]; "@odata.nextLink"?: string; "@odata.deltaLink"?: string };
    for (const m of page.value ?? []) if (!m["@removed"]) raw.push(m);
    if (page["@odata.deltaLink"]) {
      cursor = page["@odata.deltaLink"];
      url = undefined;
    } else {
      url = page["@odata.nextLink"];
      // Stop at the cap but keep the nextLink: Graph resumes from it next time.
      if(!url) throw new Error("Graph did not return an inbox cursor.");
      if (pages>=10 || raw.length >= (start ? PAGE_CAP : FIRST_SYNC_CAP)) {
        more=true;
        cursor = url;
        url = undefined;
      }
    }
  }
  const messages: FetchedMessage[] = [];
  for (const m of raw) {
    const direction = folder === "sentitems" ? "OUTBOUND" : "INBOUND";
    const headers = direction === "INBOUND" ? await inboundHeaders(mailbox, m.id) : {};
    if(headers===null)continue;
    messages.push({
      providerMessageId: m.internetMessageId ?? m.id,
      threadId: m.conversationId ?? null,
      inReplyTo: headers["in-reply-to"] ?? null,
      from: (m.from?.emailAddress?.address ?? "").toLowerCase(),
      to: (m.toRecipients ?? []).map((r) => r.emailAddress?.address).filter(Boolean).join(", ") || null,
      subject: m.subject ?? null,
      text: m.body?.content ?? "",
      receivedAt: new Date(m.receivedDateTime ?? m.sentDateTime ?? Date.now()),
      headers,
      direction,
    });
  }
  return { messages, cursor, more, reset: !start };
}

function parseCursor(cursor: string | null): DeltaCursor {
  if (!cursor) return {};
  try {
    return JSON.parse(cursor) as DeltaCursor;
  } catch {
    return {};
  }
}

export const microsoftProvider: MailProvider = {
  async send(mailbox: Mailbox, msg: OutgoingMessage): Promise<SendResult> {
    const messageId = newMessageId(msg.from.email);
    const mime = Buffer.from(buildMime(msg, messageId), "utf8").toString("base64");
    const draftRes = await graph(mailbox, "/me/messages", { method: "POST", headers: { "Content-Type": "text/plain" }, body: mime });
    if (!draftRes.ok) {
      const detail = await draftRes.text().catch(() => "");
      throw new Error(`Microsoft draft failed (${draftRes.status}): ${detail.slice(0, 300)}`);
    }
    const draft = (await draftRes.json()) as GraphMessage;
    const sendRes = await graph(mailbox, `/me/messages/${encodeURIComponent(draft.id)}/send`, { method: "POST" }, { sending: true });
    if (!sendRes.ok) {
      const detail = await sendRes.text().catch(() => "");
      // Not sent: remove the orphan draft (best effort).
      await graph(mailbox, `/me/messages/${encodeURIComponent(draft.id)}`, { method: "DELETE" }).catch(() => null);
      throw new Error(`Microsoft send failed (${sendRes.status}): ${detail.slice(0, 300)}`);
    }
    return { providerMessageId: draft.internetMessageId ?? messageId, threadId: draft.conversationId ?? null };
  },

  async fetchSince(mailbox: Mailbox, cursor: string | null): Promise<FetchResult> {
    const c = parseCursor(cursor);
    const inbox = await syncFolder(mailbox, "inbox", c.inbox);
    const sent = await syncFolder(mailbox, "sentitems", c.sentitems);
    const next: DeltaCursor = { inbox: inbox.cursor, sentitems: sent.cursor };
    return { messages: [...inbox.messages, ...sent.messages], cursor: JSON.stringify(next), more: inbox.more || sent.more, reset:inbox.reset };
  },

  async verify(mailbox: Mailbox) {
    try {
      const res = await graph(mailbox, "/me/mailFolders/inbox?$select=id");
      return res.ok ? { ok: true } : { ok: false, error: `Microsoft answered ${res.status}` };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  },
};
