// AgentMail wire format from Scalar's mailbox branch. Only workspace keys are used.
import { fetchWithTimeout } from "@/lib/http";
import { observed } from "@/lib/admetos/observability";

const BASE = "https://api.agentmail.to/v0";

export class AgentMailError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "AgentMailError";
    this.status = status;
  }
}

async function am<T>(
  key: string,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  const res = await observed(
    "scalar.integrations.mail",
    () =>
      fetchWithTimeout(
        `${BASE}${path}`,
        {
          method,
          redirect: "error",
          headers: {
            Authorization: `Bearer ${key.trim()}`,
            "Content-Type": "application/json",
            ...(extraHeaders ?? {}),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        },
        10000,
      ),
    undefined,
    3,
  );
  const text = await res.text();
  if (!res.ok) {
    throw new AgentMailError(`AgentMail ${method} failed (${res.status})`, res.status);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

async function amGet<T>(key: string, path: string): Promise<T> {
  return am<T>(key, "GET", path);
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

/* ------------------------------ Inboxes ------------------------------ */

export interface AgentMailInbox {
  inboxId: string;
  email: string;
  displayName?: string;
  clientId?: string;
  status?: string;
}

function parseInbox(raw: Record<string, unknown>): AgentMailInbox {
  const inboxId = str(raw.inbox_id) ?? str(raw.email) ?? "";
  return {
    inboxId,
    email: str(raw.email) ?? inboxId,
    displayName: str(raw.display_name),
    clientId: str(raw.client_id),
    status: str(raw.status),
  };
}

export async function getInbox(key: string, idOrAddress: string) {
  const raw = await amGet<Record<string, unknown>>(key, "/inboxes/" + encodeURIComponent(idOrAddress));
  return parseInbox(raw);
}

/** Create an inbox. `domain` must already be a verified custom domain on the
 *  organization (or omitted for the default agentmail.to domain). clientId is
 *  an idempotency key: re-creating with the same one returns the same inbox. */
export async function createInbox(
  key: string,
  input: { username: string; domain?: string; displayName?: string; clientId?: string },
): Promise<AgentMailInbox> {
  const raw = await am<Record<string, unknown>>(key, "POST", "/inboxes", {
    username: input.username,
    ...(input.domain ? { domain: input.domain } : {}),
    ...(input.displayName ? { display_name: input.displayName } : {}),
    ...(input.clientId ? { client_id: input.clientId } : {}),
  });
  return parseInbox(raw);
}

/* ------------------------------ Sending ------------------------------ */

export interface SendInput {
  to: string[];
  subject: string;
  text: string;
  html?: string;
  headers?: Record<string, string>;
  labels?: string[];
}

export interface SendResult {
  messageId: string;
  threadId?: string;
}

export async function sendMessage(key: string, inboxId: string, input: SendInput): Promise<SendResult> {
  const raw = await am<Record<string, unknown>>(
    key,
    "POST",
    `/inboxes/${encodeURIComponent(inboxId)}/messages/send`,
    {
      to: input.to,
      subject: input.subject,
      text: input.text,
      ...(input.html ? { html: input.html } : {}),
      ...(input.headers ? { headers: input.headers } : {}),
      ...(input.labels ? { labels: input.labels } : {}),
      track_opens: false,
    },
  );
  return { messageId: str(raw.message_id) ?? "", threadId: str(raw.thread_id) };
}

/** Reply in-thread: AgentMail sets In-Reply-To / References itself. */
export async function replyToMessage(
  key: string,
  inboxId: string,
  messageId: string,
  input: { text: string; html?: string; headers?: Record<string, string>; labels?: string[] },
): Promise<SendResult> {
  const raw = await am<Record<string, unknown>>(
    key,
    "POST",
    `/inboxes/${encodeURIComponent(inboxId)}/messages/${encodeURIComponent(messageId)}/reply`,
    {
      text: input.text,
      ...(input.html ? { html: input.html } : {}),
      ...(input.headers ? { headers: input.headers } : {}),
      ...(input.labels ? { labels: input.labels } : {}),
      track_opens: false,
    },
  );
  return { messageId: str(raw.message_id) ?? "", threadId: str(raw.thread_id) };
}

/* ------------------------------ Reading ------------------------------ */

export interface AgentMailMessage {
  inboxId: string;
  threadId: string;
  messageId: string;
  labels: string[];
  timestamp?: string;
  from: string;
  to: string[];
  subject?: string;
  text?: string;
  html?: string;
  inReplyTo?: string;
  references: string[];
  headers: Record<string, string>;
  rfcMessageId?: string;
  dmarcDomain?: string;
}

function strArr(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

export function parseMessage(raw: Record<string, unknown>): AgentMailMessage {
  const authentication = raw.authentication_results as Record<string, unknown> | undefined;
  const headersRaw = raw.headers;
  const headers: Record<string, string> = {};
  if (headersRaw && typeof headersRaw === "object") {
    for (const [k, v] of Object.entries(headersRaw as Record<string, unknown>)) {
      if (typeof v === "string") headers[k.toLowerCase()] = v;
      else if (Array.isArray(v)) headers[k.toLowerCase()] = v.filter((x) => typeof x === "string").join(", ");
    }
  }
  return {
    inboxId: str(raw.inbox_id) ?? "",
    threadId: str(raw.thread_id) ?? "",
    messageId: str(raw.message_id) ?? "",
    labels: strArr(raw.labels),
    timestamp: str(raw.timestamp) ?? str(raw.created_at),
    from: str(raw.from) ?? "",
    to: strArr(raw.to),
    subject: str(raw.subject),
    text: str(raw.text) ?? str(raw.extracted_text),
    html: str(raw.html),
    inReplyTo: str(raw.in_reply_to),
    references: strArr(raw.references),
    headers,
    rfcMessageId: headers["message-id"],
    dmarcDomain:
      authentication?.dmarc === "pass" ? str(authentication.dmarc_domain)?.toLowerCase() : undefined,
  };
}

// Freeze the time range while following opaque provider pages. A timestamp
// alone loses messages when several rows share the last instant on the page.
export async function listReceivedMessages(
  key: string,
  inboxId: string,
  opts: { after: string; before: string; page?: string },
) {
  const params = new URLSearchParams({
    labels: "received",
    ascending: "true",
    limit: "25",
    after: opts.after,
    before: opts.before,
    include_spam: "false",
    include_blocked: "false",
  });
  if (opts.page) params.set("page_token", opts.page);
  const url = `/inboxes/${encodeURIComponent(inboxId)}/messages`;
  const list = await amGet<{ messages?: Record<string, unknown>[]; next_page_token?: unknown }>(
    key,
    url + "?" + params,
  );
  const invalid = () => new AgentMailError("AgentMail message or page mismatch.", 502);
  if (!Array.isArray(list.messages) || list.messages.length > 25) throw invalid();
  const page = str(list.next_page_token);
  if (list.next_page_token != null && (!page || page.length > 4096 || page === opts.page)) throw invalid();
  const messages: AgentMailMessage[] = [];
  // Fetch the canonical records in small groups. One failed read preserves
  // the entire cursor. Replays are safe under the unique inbox + message key.
  for (let i = 0; i < list.messages.length; i += 4) {
    const group = await Promise.all(
      list.messages.slice(i, i + 4).map(async (item) => {
        const id = str(item?.message_id);
        if (!id || id === "." || id === ".." || item.inbox_id !== inboxId) throw invalid();
        const raw = await amGet<Record<string, unknown>>(key, url + "/" + encodeURIComponent(id));
        const message = parseMessage(raw);
        if (
          message.inboxId !== inboxId ||
          message.messageId !== id ||
          !message.labels.includes("received") ||
          !message.timestamp ||
          !Number.isFinite(Date.parse(message.timestamp)) ||
          !message.from
        )
          throw invalid();
        return message;
      }),
    );
    messages.push(...group);
  }
  return { messages, page };
}

/* ------------------------------ Domains ------------------------------ */

export interface AgentMailDnsRecord {
  type: "TXT" | "CNAME" | "MX" | string;
  name: string;
  value: string;
  status: "MISSING" | "INVALID" | "VALID" | string;
  priority?: number;
}

export interface AgentMailDomain {
  domainId: string;
  domain: string;
  status: "NOT_STARTED" | "PENDING" | "INVALID" | "FAILED" | "VERIFYING" | "VERIFIED" | string;
  records: AgentMailDnsRecord[];
  inboundEnabled?: boolean;
  feedbackEnabled?: boolean;
}

function parseDomain(raw: Record<string, unknown>): AgentMailDomain {
  const records = Array.isArray(raw.records)
    ? (raw.records as Record<string, unknown>[]).map((r) => ({
        type: str(r.type) ?? "",
        name: str(r.name) ?? "",
        value: str(r.value) ?? "",
        status: str(r.status) ?? "MISSING",
        priority: typeof r.priority === "number" ? r.priority : undefined,
      }))
    : [];
  return {
    domainId: str(raw.domain_id) ?? "",
    domain: str(raw.domain) ?? "",
    status: str(raw.status) ?? "PENDING",
    records,
    inboundEnabled: typeof raw.inbound_enabled === "boolean" ? raw.inbound_enabled : undefined,
    feedbackEnabled: typeof raw.feedback_enabled === "boolean" ? raw.feedback_enabled : undefined,
  };
}

/** Register a custom sending domain; the response carries the DNS records
 *  to publish (MX to AgentMail, SPF TXT, DKIM CNAMEs, DMARC TXT). Idempotent
 *  on the provider side for an already-registered domain (409 -> fetched). */
export async function createDomain(key: string, domain: string): Promise<AgentMailDomain> {
  try {
    const raw = await am<Record<string, unknown>>(key, "POST", "/domains", {
      domain,
      inbound_enabled: true,
      feedback_enabled: true,
      tracking_enabled: false,
    });
    return parseDomain(raw);
  } catch (e) {
    if (e instanceof AgentMailError && e.status === 409) return getDomain(key, domain);
    throw e;
  }
}

export async function getDomain(key: string, domainIdOrName: string): Promise<AgentMailDomain> {
  const raw = await amGet<Record<string, unknown>>(key, `/domains/${encodeURIComponent(domainIdOrName)}`);
  return parseDomain(raw);
}

/** Ask AgentMail to re-check the DNS records now. Best-effort: not every
 *  plan exposes the endpoint, and a 404/405 simply means "poll getDomain". */
export async function verifyDomain(key: string, domainIdOrName: string): Promise<AgentMailDomain> {
  try {
    // Verification answers 204. Always read the authoritative record after it.
    await am(key, "POST", `/domains/${encodeURIComponent(domainIdOrName)}/verify`);
  } catch (e) {
    if (!(e instanceof AgentMailError && (e.status === 404 || e.status === 405))) throw e;
  }
  return getDomain(key, domainIdOrName);
}
