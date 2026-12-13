/**
 * The production adapters behind the signal detectors' ports: the Admetos
 * Graph over HTTP, and the enrichment provider (Explorium). Both are inert
 * unless configured, and tests swap them for fakes.
 */

import { machineToken, timedFetch, tokenKey, type BusConfig, type BusDeps } from "@/lib/admetos/bus";
import { getCompanyFunding, getCompanyTechStack, isExploriumConfigured } from "@/lib/explorium";

import type { CompanyFact, EnrichmentSource, GraphNode, GraphReader, Neighbourhood } from "./detectors";

/** Thrown when the Graph cannot answer: the caller says so instead of reporting nothing found. */
export class GraphUnavailable extends Error {
  constructor(reason: string) {
    super(`The Admetos Graph is unavailable: ${reason}`);
    this.name = "GraphUnavailable";
  }
}

/**
 * The Graph's three reads (ADR 0067) for one org, with Scalar's machine token
 * at the events audience and `events:read`. A 401 drops the cached token and
 * tries once more; a 404 on a node is "not on the Graph", anything else throws.
 */
export function httpGraphReader(cfg: BusConfig, orgId: string, deps: BusDeps): GraphReader {
  async function get(path: string, allowMissing = false): Promise<unknown> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const tok = await machineToken(cfg, orgId, "events:read", deps);
      if (!tok.ok) throw new GraphUnavailable(tok.outcome.kind === "ok" ? "token refused" : tok.outcome.reason);
      let res: Response;
      try {
        res = await timedFetch(deps.fetch, `${cfg.eventsUrl}${path}`, {
          headers: { authorization: `Bearer ${tok.token}`, accept: "application/json" },
          redirect: "manual",
        });
      } catch {
        throw new GraphUnavailable("no answer in time");
      }
      if (res.status === 401 && attempt === 0) {
        deps.cache.evict(tokenKey(cfg, orgId, "events:read"));
        continue;
      }
      if (res.status === 404 && allowMissing) return null;
      if (!res.ok) throw new GraphUnavailable(`HTTP ${res.status}`);
      return res.json();
    }
    throw new GraphUnavailable("token refused");
  }
  const q = (params: Record<string, string | number>) =>
    new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
  return {
    async node(urn) {
      return (await get(`/v1/graph/nodes/${encodeURIComponent(urn)}`, true)) as GraphNode | null;
    },
    async neighbours(urn, depth) {
      return (await get(`/v1/graph/neighbours?${q({ urn, depth, limit: 50 })}`)) as Neighbourhood;
    },
    async search({ is, q: text, limit }) {
      const body = (await get(`/v1/graph/search?${q({ is, q: text.slice(0, 200), limit })}`)) as { nodes?: GraphNode[] };
      return body.nodes ?? [];
    },
  };
}

// ── Explorium ────────────────────────────────────────────────────────────

/** The first non-empty string under a key matching one of `keys`, searched depth first. */
function pickString(value: unknown, keys: readonly string[], depth = 0): string | undefined {
  if (depth > 6 || value == null) return undefined;
  if (Array.isArray(value)) {
    for (const v of value) {
      const f = pickString(v, keys, depth + 1);
      if (f) return f;
    }
    return undefined;
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (typeof v === "string" && v.trim() && keys.includes(k.toLowerCase())) return v.trim();
    }
    for (const v of Object.values(value as Record<string, unknown>)) {
      const f = pickString(v, keys, depth + 1);
      if (f) return f;
    }
  }
  return undefined;
}

function pickStrings(value: unknown, keys: readonly string[], depth = 0, out: string[] = []): string[] {
  if (depth > 6 || value == null || out.length >= 50) return out;
  if (Array.isArray(value)) {
    for (const v of value) pickStrings(v, keys, depth + 1, out);
  } else if (typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (keys.includes(k.toLowerCase()) && Array.isArray(v)) {
        for (const x of v) if (typeof x === "string" && x.trim()) out.push(x.trim());
      } else pickStrings(v, keys, depth + 1, out);
    }
  }
  return out;
}

const NAME_KEYS = ["name", "business_name", "company_name"];
const DOMAIN_KEYS = ["domain", "website", "business_domain"];

/**
 * Explorium's funding and technographics for a company, as facts. Explorium
 * matches by domain; the fact names the company only when its payload does, so
 * a payload without a name produces nothing (the detector needs name AND
 * domain). Nothing here is dated by Explorium except funding, so a tech stack
 * is observed when it was read, and is one fact per distinct stack.
 */
export function exploriumEnrichmentSource(now: () => Date = () => new Date()): EnrichmentSource | null {
  if (!isExploriumConfigured()) return null;
  return {
    name: "explorium",
    async facts({ domain }) {
      const out: CompanyFact[] = [];
      const funding = await getCompanyFunding(domain).catch(() => null);
      if (funding) {
        const date = pickString(funding, ["last_funding_date", "last_funding_round_date", "funding_date"]);
        const round = pickString(funding, ["last_funding_round", "last_funding_round_type", "funding_round_type"]);
        const at = date ? Date.parse(date) : NaN;
        if (Number.isFinite(at)) {
          out.push({
            kind: "FUNDING",
            title: round ? `Raised a ${round.slice(0, 60)} round` : "Raised a funding round",
            observedAt: new Date(at),
            ref: `funding:${new Date(at).toISOString().slice(0, 10)}`,
            subject: { name: pickString(funding, NAME_KEYS) ?? null, domain: pickString(funding, DOMAIN_KEYS) ?? domain },
          });
        }
      }
      const tech = await getCompanyTechStack(domain).catch(() => null);
      if (tech) {
        const stack = [...new Set(pickStrings(tech, ["full_tech_stack", "technologies", "tech_stack"]).map((t) => t.toLowerCase()))].sort();
        if (stack.length > 0) {
          out.push({
            kind: "TECH_STACK",
            title: `Runs ${stack.slice(0, 3).join(", ")}${stack.length > 3 ? ` and ${stack.length - 3} more` : ""}`.slice(0, 200),
            observedAt: now(),
            ref: `tech:${stack.join(",").slice(0, 300)}`,
            subject: { name: pickString(tech, NAME_KEYS) ?? null, domain: pickString(tech, DOMAIN_KEYS) ?? domain },
          });
        }
      }
      return out;
    },
  };
}
