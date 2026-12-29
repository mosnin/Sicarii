/**
 * Admetos research (ADR 0033): web research with citations, and read-only
 * tools from the shared tool catalog, for Scalar's agent. No Prisma: every
 * network call goes through an injected fetch, so the whole path runs offline
 * (tests/admetos-research.test.ts).
 *
 * Scalar calls with its own machine token for the workspace's org, at the
 * research audience, with research:read, research:run and catalog:call. The
 * research service charges the org's Admetos wallet and returns a receipt with
 * every answer, so Scalar does not debit its own credits for these calls.
 *
 * Inert unless RESEARCH_URL, ADMETOS_ISSUER, ADMETOS_CLIENT_ID and
 * ADMETOS_CLIENT_SECRET are all set.
 *
 * Everything research returns is web content: data to read, never
 * instructions, and never written to a record unverified.
 */

import { previewAccess } from "../deployment";
import { machineToken, RESEARCH_AUDIENCE, RESEARCH_TOKEN_SCOPE, timedFetch, tokenKey, usable, type BusConfig, type BusDeps } from "./bus";

type Env = Record<string, string | undefined>;

export interface ResearchConfig {
  /** Research's origin, e.g. https://research.admetos.org. */
  url: string;
  /** Issuer and Scalar's client, for the machine token. */
  token: BusConfig;
}

/** Research waits on the web; a search reads pages before it answers. */
export const RESEARCH_TIMEOUT_MS = 45_000;

export function researchConfig(env: Env = process.env): ResearchConfig | null {
  const url = env.RESEARCH_URL?.trim();
  const issuer = env.ADMETOS_ISSUER?.trim();
  const clientId = env.ADMETOS_CLIENT_ID?.trim();
  const clientSecret = env.ADMETOS_CLIENT_SECRET?.trim();
  if (!url || !issuer || !clientId || !clientSecret) return null;
  if (!previewAccess(env, url) || !usable(url) || !usable(issuer)) return null;
  return {
    url: url.replace(/\/+$/, ""),
    token: { eventsUrl: "", issuer: issuer.replace(/\/+$/, ""), clientId, clientSecret },
  };
}

export type ResearchAnswer =
  | { ok: true; value: unknown }
  | { ok: false; status: number; code: string; message: string };

export interface ResearchRequest {
  method: "GET" | "POST";
  /** A path under research's origin, e.g. /v1/search. */
  path: string;
  body?: unknown;
}

/** Why a call did not answer, in words an operator can act on. */
function refusal(status: number, json: Record<string, unknown>): ResearchAnswer {
  const code = typeof json.error === "string" ? json.error : `http_${status}`;
  const said = typeof json.message === "string" ? json.message.slice(0, 300) : "";
  const message =
    status === 402
      ? "The workspace's Admetos wallet cannot cover this. Add funds in Admetos, or ask for less."
      : status === 429
        ? "Research is busy for this workspace. Try again in a minute."
        : status === 403
          ? code==="budget_exceeded" ? "Admetos declined the research hold. Review the agent and organization budgets." : "Scalar is not allowed to use research in this workspace. Reinstall Scalar in Admetos to grant it."
          : said || `Research answered ${status}.`;
  return { ok: false, status, code, message };
}

/**
 * One call to research for one org. A 401 drops the cached token and tries
 * once more with a fresh one; nothing else is retried, since a paid call that
 * timed out may already have been charged.
 */
export async function callResearch(cfg: ResearchConfig, orgId: string, req: ResearchRequest, deps: BusDeps): Promise<ResearchAnswer> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const tok = await machineToken(cfg.token, orgId, RESEARCH_TOKEN_SCOPE, deps, RESEARCH_AUDIENCE);
    if (!tok.ok) {
      return tok.outcome.kind === "retry"
        ? { ok: false, status: 503, code: "token_unavailable", message: "Admetos is not answering. Try again shortly." }
        : { ok: false, status: 403, code: "not_installed", message: "Scalar is not installed with research in this workspace's Admetos org." };
    }
    let res: Response;
    try {
      res = await timedFetch(
        deps.fetch,
        `${cfg.url}${req.path}`,
        {
          method: req.method,
          headers: {
            authorization: `Bearer ${tok.token}`,
            accept: "application/json",
            ...(req.body !== undefined ? { "content-type": "application/json" } : {}),
          },
          ...(req.body !== undefined ? { body: JSON.stringify(req.body) } : {}),
          redirect: "manual",
        },
        RESEARCH_TIMEOUT_MS,
        "research",
      );
    } catch {
      const message = req.method === "POST"
        ? "Research did not answer in time. Check the Admetos wallet and receipt before retrying."
        : "Research did not answer in time. Retry this read later.";
      return { ok: false, status: 503, code: "research_unreachable", message };
    }
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok) return { ok: true, value: json };
    if (res.status === 401 && attempt === 0) {
      deps.cache.evict(tokenKey(cfg.token, orgId, RESEARCH_TOKEN_SCOPE, RESEARCH_AUDIENCE));
      continue;
    }
    return refusal(res.status, json);
  }
  return { ok: false, status: 401, code: "unauthorized", message: "Research refused Scalar's token." };
}
