import { createHash } from "node:crypto";
import { clientDocumentUrl, fetchDocument, type LoadDocument } from "./transport";

const MAX_BYTES = 5 * 1024;
export const CHATGPT_ID = "https://chatgpt.com/oauth/client.json";
const CHATGPT_RETURN = "https://chatgpt.com/connector_platform_oauth_redirect";

export interface ClientDocument {
  clientId: string;
  name: string;
  redirectUris: string[];
  refresh: boolean;
}

function strings(input: unknown): input is string[] {
  return (
    Array.isArray(input) &&
    input.length > 0 &&
    input.every((v) => typeof v === "string" && v && v.trim() === v)
  );
}

function acceptsCode(raw: Record<string, unknown>) {
  const methods = raw.token_endpoint_auth_methods_supported;
  const preferred = raw.token_endpoint_auth_method;
  const choices = methods === undefined ? [preferred === undefined ? "none" : preferred] : methods;
  return (
    strings(choices) &&
    choices.includes("none") &&
    !choices.some((m) => m.startsWith("client_secret")) &&
    (preferred === undefined || (typeof preferred === "string" && choices.includes(preferred))) &&
    (raw.response_types === undefined ||
      (strings(raw.response_types) && raw.response_types.includes("code"))) &&
    (raw.grant_types === undefined ||
      (strings(raw.grant_types) && raw.grant_types.includes("authorization_code")))
  );
}

function callbackFor(address: string, site: URL) {
  if (address.length > 2048 || /[#*]/.test(address)) return false;
  try {
    const url = new URL(address);
    if (url.username || url.password || url.href !== address) return false;
    if (site.href === CHATGPT_ID) return address === CHATGPT_RETURN;
    // A named web client returns to the same origin. Installed clients may
    // instead register an exact loopback callback including its port.
    return (
      url.origin === site.origin ||
      (url.protocol === "http:" && !!url.port && ["127.0.0.1", "[::1]"].includes(url.hostname))
    );
  } catch {
    return false;
  }
}

export function parseDocument(value: unknown, id: string): ClientDocument | null {
  const target = clientDocumentUrl(id);
  if (!target || !value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.client_id !== id || typeof raw.client_name !== "string" || !acceptsCode(raw)) return null;
  // Never read secondary URLs, inline keys or privileged settings from a client.
  for (const key of [
    "client_secret",
    "client_secret_expires_at",
    "client_id_issued_at",
    "jwks",
    "skip_consent",
    "require_pkce",
    "resources",
    "backchannel_logout_uri",
    "disabled",
  ])
    if (key in raw) return null;
  const name = raw.client_name.trim();
  if (!name || name.length > 100 || /[\p{Cc}\p{Cf}]/u.test(name)) return null;
  const callbacks = raw.redirect_uris;
  if (!strings(callbacks) || callbacks.length > 10 || !callbacks.every((url) => callbackFor(url, target)))
    return null;
  if (id === CHATGPT_ID && name !== "ChatGPT") return null;
  return {
    clientId: id,
    name,
    redirectUris: [...new Set(callbacks)].sort(),
    refresh: Array.isArray(raw.grant_types) && raw.grant_types.includes("refresh_token"),
  };
}

export function documentRevision(doc: ClientDocument) {
  return createHash("sha256")
    .update(JSON.stringify([doc.clientId, doc.name, doc.redirectUris, doc.refresh]))
    .digest("base64url");
}

async function read(res: Response) {
  const body = res.body;
  if (
    !body ||
    !/^application\/json(?:\s*;|$)/i.test(res.headers.get("content-type") ?? "") ||
    Number(res.headers.get("content-length")) > MAX_BYTES
  ) {
    await body?.cancel();
    return null;
  }
  const reader = body.getReader();
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } finally {
    reader.releaseLock();
  }
}

type Cached = { doc: ClientDocument; until: number; etag?: string; policy: string };
function age(headers: Headers, policy: string) {
  if (/(?:^|,)\s*no-cache\b/i.test(policy)) return 0;
  const seconds = Number(/(?:^|,)\s*max-age=(\d+)\s*(?:,|$)/i.exec(policy)?.[1] ?? 0);
  const elapsed = Number(headers.get("age") ?? 0);
  if (!Number.isFinite(elapsed) || elapsed < 0) return 0;
  return Math.max(0, Math.min(300, seconds - elapsed)) * 1000;
}

// One in-flight read per address in this process. A cache miss is never
// authority to grant access. A stale document requires a successful check.
export function clientDirectory(load: LoadDocument = fetchDocument, now = Date.now) {
  const known = new Map<string, Cached>();
  const active = new Map<string, Promise<ClientDocument | null>>();
  async function download(url: URL, prior?: Cached) {
    const res = await load(url, AbortSignal.timeout(5000), prior?.etag);
    const renewed = res.status === 304 && !!prior?.etag;
    if (res.status !== 200 && !renewed) {
      await res.body?.cancel();
      return null;
    }
    const doc = renewed ? prior.doc : parseDocument(await read(res), url.href);
    const policy = res.headers.get("cache-control") ?? (renewed ? prior.policy : "");
    known.delete(url.href);
    if (!doc) return null;
    if (!/(?:^|,)\s*(?:no-store|private)\b/i.test(policy)) {
      const tag = res.headers.get("etag") ?? (renewed ? prior.etag : undefined);
      const etag = tag && /^(?:W\/)?"[\x21\x23-\x7e]{0,254}"$/.test(tag) ? tag : undefined;
      if (known.size >= 256) known.delete(known.keys().next().value!);
      known.set(url.href, { doc, etag, policy, until: now() + age(res.headers, policy) });
    }
    return doc;
  }
  return async (id: string) => {
    const url = clientDocumentUrl(id);
    if (!url) return null;
    const prior = known.get(id);
    if (prior && prior.until > now()) return prior.doc;
    const pending = active.get(id);
    if (pending) return pending;
    if (active.size >= 16) return null;
    const task = download(url, prior)
      .catch(() => null)
      .finally(() => {
        active.delete(id);
      });
    active.set(id, task);
    return task;
  };
}

export const readClientDocument = clientDirectory();
