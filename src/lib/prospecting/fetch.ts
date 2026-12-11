// The one network door for prospecting: a bounded, SSRF-guarded GET.
//
// Every URL here is derived from a company website an agent or a CSV can
// write, so each hop (including every redirect) must pass the SSRF guard and
// resolve to public addresses. Bodies are read with a hard byte cap and a
// timeout, and a bot-challenge page is reported as "challenged", never as
// the company's real content (and never as "unreachable").

import { safeHttpUrl, resolvesToPublicIp } from "@/lib/ssrf";

export const PAGE_CAP_BYTES = 2 * 1024 * 1024; // 2 MB per page
export const FEED_CAP_BYTES = 8 * 1024 * 1024; // 8 MB per ATS job feed
const MAX_REDIRECTS = 4;
const USER_AGENT = "Mozilla/5.0 (compatible; ScalarBot/1.0; +https://tryscalar.xyz)";

export type FetchOutcome =
  | { ok: true; url: string; status: number; body: string; headers: Record<string, string>; truncated: boolean }
  | { ok: false; url: string; reason: "blocked" | "unreachable" | "challenged" | "http_error"; status?: number };

// Signatures of bot-protection interstitials (Cloudflare, Akamai, Imperva,
// PerimeterX, DataDome, Sucuri). Seeing one means "we could not look", which
// is different from "the site is down".
const CHALLENGE_PATTERNS: RegExp[] = [
  /<title>\s*just a moment\.\.\.\s*<\/title>/i,
  /cf-browser-verification|cf_chl_opt|challenge-platform/i,
  /attention required!\s*\|\s*cloudflare/i,
  /_incapsula_resource|incapsula incident/i,
  /px-captcha|perimeterx/i,
  /datadome|dd_cookie_test/i,
  /sucuri website firewall/i,
  /<title>\s*access denied\s*<\/title>[\s\S]{0,2000}akamai/i,
];

export function looksChallenged(status: number, headers: Record<string, string>, body: string): boolean {
  if (headers["cf-mitigated"] === "challenge") return true;
  const head = body.slice(0, 20_000);
  if (CHALLENGE_PATTERNS.some((re) => re.test(head))) return true;
  return (status === 403 || status === 429 || status === 503) && /captcha|challenge|bot detection/i.test(head);
}

async function readCapped(res: Response, cap: number): Promise<{ text: string; truncated: boolean }> {
  if (!res.body) return { text: "", truncated: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.byteLength > cap) {
      chunks.push(value.subarray(0, cap - total));
      total = cap;
      truncated = true;
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.byteLength;
  }
  return { text: new TextDecoder("utf-8", { fatal: false }).decode(buf), truncated };
}

/**
 * GET a public HTTPS URL. Follows redirects by hand so every hop is checked.
 * Never throws: failures come back as { ok: false, reason }.
 */
export async function safeGet(
  rawUrl: string,
  opts: { capBytes?: number; timeoutMs?: number; accept?: string } = {},
): Promise<FetchOutcome> {
  const cap = opts.capBytes ?? PAGE_CAP_BYTES;
  const timeoutMs = opts.timeoutMs ?? 12_000;
  let current = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const target = safeHttpUrl(current);
    if (!target || !(await resolvesToPublicIp(target.hostname).catch(() => false))) {
      return { ok: false, url: current, reason: "blocked" };
    }
    let res: Response;
    try {
      res = await fetch(target.toString(), {
        redirect: "manual",
        headers: { "User-Agent": USER_AGENT, Accept: opts.accept ?? "text/html,application/xhtml+xml,*/*;q=0.8" },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      return { ok: false, url: target.toString(), reason: "unreachable" };
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      await res.body?.cancel().catch(() => undefined);
      if (!loc) return { ok: false, url: target.toString(), reason: "http_error", status: res.status };
      try {
        current = new URL(loc, target).toString();
      } catch {
        return { ok: false, url: target.toString(), reason: "http_error", status: res.status };
      }
      continue;
    }
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    let body = "";
    let truncated = false;
    try {
      ({ text: body, truncated } = await readCapped(res, cap));
    } catch {
      return { ok: false, url: target.toString(), reason: "unreachable" };
    }
    if (looksChallenged(res.status, headers, body)) {
      return { ok: false, url: target.toString(), reason: "challenged", status: res.status };
    }
    if (!res.ok) return { ok: false, url: target.toString(), reason: "http_error", status: res.status };
    return { ok: true, url: target.toString(), status: res.status, body, headers, truncated };
  }
  return { ok: false, url: current, reason: "http_error" };
}
