// These checks describe requirements for the selected workflow. They do not
// connect to a service or establish that an operator granted access. Keep this
// module importable from scripts/doctor.mjs and from the Next.js server.
type Env = Record<string, string | undefined>;
type Backend = "postgres" | "upstash" | "memory" | "unavailable";

// Read at worker registration and at each dispatch. An invalid value
// must never silently expand or collapse the active partition set.
export function deliveryLanes(env: Env = process.env) {
  const value = env.SCALAR_DELIVERY_LANES?.trim() || "1";
  return /^(?:1|2|4|8|16|32)$/.test(value) ? Number(value) : null;
}

export const AUDIENCE = "https://admetos-scalar-telemetry.mosninco.workers.dev";
export const INGEST = AUDIENCE + "/v1/traces";
export type Destination = { url: string; headers: Headers; identity: boolean };

// The standard OTLP configuration remains portable. A dedicated, exact
// destination is the only endpoint eligible for Vercel workload identity.
export function traceDestination(env: Env = process.env): Destination | null {
  const base = env.OTEL_EXPORTER_OTLP_ENDPOINT;
  const target = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || (base && base.replace(/\/$/, "") + "/v1/traces");
  if (!target) return null;
  try {
    const url = new URL(target);
    if (url.protocol !== "https:" || url.username || url.password || url.hash) return null;
    const identity = url.href === INGEST;
    const headers = new Headers();
    if (
      url.origin === AUDIENCE &&
      (!identity || env.VERCEL !== "1" || env.VERCEL_ENV !== "production" || env.OTEL_EXPORTER_OTLP_HEADERS)
    )
      return null;
    for (const item of (env.OTEL_EXPORTER_OTLP_HEADERS ?? "").split(",")) {
      if (!item.trim()) continue;
      const i = item.indexOf("=");
      if (i <= 0) return null;
      headers.set(item.slice(0, i).trim(), decodeURIComponent(item.slice(i + 1).trim()));
    }
    headers.set("content-type", "application/json");
    return { url: url.href, headers, identity };
  } catch {
    return null;
  }
}

const profiles = {
  workspace: ["database", "limits", "identity", "origin", "isolation"],
  gateway: ["events", "jobs"],
  direct: ["oauth"],
  billing: ["billing"],
  research: ["research"],
  delivery: ["delivery"],
  assistant: ["assistant"],
  monitoring: ["traces"],
  live: ["live"],
  registrar: ["registrar"],
  graph: ["graph"],
  platform: [],
} as const;
export type Profile = keyof typeof profiles;
export type Requirement = (typeof profiles)[Profile][number];
export const profileNames = Object.keys(profiles) as Profile[];

const prerequisites: Record<Profile, readonly Profile[]> = {
  workspace: [],
  gateway: ["workspace"],
  direct: ["gateway"],
  billing: ["gateway"],
  research: ["billing"],
  delivery: ["gateway"],
  assistant: ["gateway"],
  monitoring: ["workspace"],
  live: ["workspace"],
  registrar: ["delivery"],
  graph: ["gateway"],
  platform: ["research", "delivery", "direct", "assistant", "monitoring", "live"],
};

function requirements(profile: Profile): Requirement[] {
  return [...new Set([...prerequisites[profile].flatMap(requirements), ...profiles[profile]])];
}

function origin(raw?: string) {
  if (!raw?.trim()) return;
  try {
    const url = new URL(raw.trim());
    if (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.hash &&
      !url.search &&
      url.pathname === "/" &&
      url.origin === raw.trim().replace(/\/$/, "")
    )
      return url.origin;
  } catch {
    /* rejected */
  }
}

// The app id and the event namespace belong to one Accounts installation.
// Never let an arbitrary request host or an ephemeral branch URL select it.
export const SALES_PREVIEW = "https://scalar-sales-preview.vercel.app";
const PREVIEW_PROJECT = "prj_xgARl0TRqm1ameN9kc7LwmpEwPst";

function isPreview(env: Env) {
  if (env.VERCEL_PROJECT_ID === PREVIEW_PROJECT || env.SCALAR_PREVIEW_ISSUER !== undefined)
    return true;
  if (!env.NEXT_PUBLIC_APP_URL) return false;
  try {
    return new URL(env.NEXT_PUBLIC_APP_URL).hostname.replace(/\.$/, "") === new URL(SALES_PREVIEW).hostname;
  } catch {
    return false;
  }
}

function previewService(raw?: string) {
  const url = origin(raw);
  if (!url) return;
  const { hostname, port } = new URL(url);
  if (port || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(hostname) || /^[\d.]+$/.test(hostname))
    return;
  if (/(^|\.)(admetos\.(org|si)|tryscalar\.xyz)$/.test(hostname) ||
      /^admetos-(?:accounts|events|billing|research|mcp)\.mosninco\.workers\.dev$/.test(hostname) ||
      url === SALES_PREVIEW)
    return;
  return url;
}

export function registrationOrigin(env: Env, published: string): string | null {
  const site = origin(env.NEXT_PUBLIC_APP_URL);
  if (!isPreview(env)) return !env.NEXT_PUBLIC_APP_URL?.trim() || site === published ? published : null;
  if (site !== SALES_PREVIEW || (env.VERCEL_PROJECT_ID && env.VERCEL_PROJECT_ID !== PREVIEW_PROJECT))
    return null;
  return site;
}

export function previewAccess(env: Env, service?: string) {
  if (!isPreview(env)) return true;
  const issuer = previewService(env.SCALAR_PREVIEW_ISSUER);
  return registrationOrigin(env, "") === SALES_PREVIEW && !!issuer &&
    issuer === origin(env.ADMETOS_ISSUER) && (service === undefined || !!previewService(service));
}

export function previewHook(env: Env) {
  const hook = env.ADMETOS_EVENTS_WEBHOOK_URL?.trim();
  return !isPreview(env) || !hook || hook === SALES_PREVIEW + "/api/webhooks/admetos";
}

function secureHttp(raw?: string) {
  if (!raw?.trim()) return false;
  try {
    const url = new URL(raw.trim());
    return url.protocol === "https:" && !url.username && !url.password && !url.hash && !url.search;
  } catch {
    return false;
  }
}

function database(raw?: string, session = false) {
  if (!raw?.trim()) return false;
  try {
    const u = new URL(raw);
    if (!["postgres:", "postgresql:"].includes(u.protocol) || !u.hostname || u.pathname.length < 2)
      return false;
    if (
      session &&
      (u.searchParams.get("pgbouncer") === "true" ||
        (u.port === "6543" && u.hostname.endsWith(".pooler.supabase.com")))
    )
      return false;
    if (
      u.searchParams.getAll("sslmode").length > 1 ||
      u.searchParams.getAll("ssl").length > 1 ||
      ["0", "false"].includes(u.searchParams.get("ssl") ?? "")
    )
      return false;
    const mode = u.searchParams.get("sslmode");
    return (
      (["require", "verify-ca", "verify-full"].includes(mode ?? "") ||
        (!mode && u.searchParams.get("ssl") === "true")) &&
      !u.hash
    );
  } catch {
    return false;
  }
}

export function validGraph(uri: string | undefined, database: string | undefined) {
  if (!uri || !database || !/^[A-Za-z0-9_-]{1,63}$/.test(database)) return false;
  try {
    const u = new URL(uri);
    return (
      ["neo4j+s:", "bolt+s:", "https:"].includes(u.protocol) &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      (!u.pathname || u.pathname === "/") &&
      /^[a-z0-9-]+\.databases\.neo4j\.io$/.test(u.hostname)
    );
  } catch {
    return false;
  }
}

function key32(raw?: string, hex = false) {
  if (!raw) return false;
  if (hex && /^[0-9a-f]{64}$/i.test(raw)) return true;
  return /^[a-zA-Z0-9+/]{43}=$/.test(raw) && Buffer.from(raw, "base64").toString("base64") === raw;
}

export type SetupIssue = { id: Requirement; variables: string[]; guidance: string };
export type DeploymentPlan = {
  issues: SetupIssue[];
  profiles: Record<Profile, { configured: boolean; missing: Requirement[] }>;
};

export function deploymentPlan(env: Env, backend: Backend, publishedOrigin: string): DeploymentPlan {
  const issues: SetupIssue[] = [];
  const value = (name: string) => env[name]?.trim() ?? "";
  const present = (name: string) =>
    !!value(name) && !/^(?:<.*>|\.{3}|replace[-_ ]?me|change[-_ ]?me)$/i.test(value(name));
  const missing = (...names: string[]) => names.filter((n) => !present(n));
  const requireIf = (ok: unknown, name: string): string[] => (ok ? [] : [name]);
  const add = (id: Requirement, variables: string[], guidance: string) => {
    if (variables.length) issues.push({ id, variables: [...new Set(variables)], guidance });
  };
  const site = origin(env.NEXT_PUBLIC_APP_URL);
  add(
    "database",
    requireIf(database(env.POSTGRES_PRISMA_URL), "POSTGRES_PRISMA_URL"),
    "Set a TLS application Postgres connection and verify the deployed schema separately.",
  );
  add(
    "limits",
    backend === "postgres"
      ? []
      : backend === "upstash"
        ? requireIf(secureHttp(env.UPSTASH_REDIS_REST_URL), "UPSTASH_REDIS_REST_URL")
        : [
            "SCALAR_RATE_LIMIT_BACKEND",
            "POSTGRES_PRISMA_URL",
            "UPSTASH_REDIS_REST_URL",
            "UPSTASH_REDIS_REST_TOKEN",
          ],
    "Select Postgres or a complete Upstash connection. Verify one shared counter across replicas.",
  );
  add(
    "origin",
    requireIf(site && site === registrationOrigin(env, publishedOrigin), "NEXT_PUBLIC_APP_URL"),
    "Match the HTTPS site to the reviewed manifest, callback and MCP resource. Keep isolated previews off production registrations.",
  );
  add(
    "identity",
    [
      ...requireIf(origin(env.ADMETOS_ISSUER), "ADMETOS_ISSUER"),
      ...requireIf(previewAccess(env), "SCALAR_PREVIEW_ISSUER"),
      ...missing("ADMETOS_CLIENT_ID", "ADMETOS_CLIENT_SECRET"),
    ],
    "Register Scalar in Accounts. On the isolated preview, pin a separate issuer. Test the callback, workspace choice and revoked membership.",
  );
  add(
    "isolation",
    ["SCALAR_LOCAL_FIXTURE", "SCALAR_TEST_DB", "SCALAR_LAB_ROUTER", "SCALAR_LAB_DB"].filter(present),
    "Remove local fixture and test flags from deployed environments.",
  );
  add(
    "jobs",
    missing("INNGEST_SIGNING_KEY", "CRON_SECRET"),
    "Connect the signed job runner. Verify a scheduled execution and the recovery queue.",
  );
  const hook = value("ADMETOS_EVENTS_WEBHOOK_URL");
  add(
    "events",
    [
      ...requireIf(origin(env.ADMETOS_EVENTS_URL) && (!isPreview(env) || previewService(env.ADMETOS_EVENTS_URL)), "ADMETOS_EVENTS_URL"),
      ...requireIf(key32(value("ADMETOS_WEBHOOK_SECRET_KEY")), "ADMETOS_WEBHOOK_SECRET_KEY"),
      ...requireIf((!hook || secureHttp(hook)) && previewHook(env), "ADMETOS_EVENTS_WEBHOOK_URL"),
    ],
    "Configure the event bus and a dedicated 32-byte base64 sealing key. Verify all required subscriptions.",
  );
  add(
    "oauth",
    [
      ...missing("MCP_OAUTH_SECRET", "OAUTH_CONSENT_SECRET"),
      ...requireIf(
        !value("MCP_OAUTH_SECRET") || value("MCP_OAUTH_SECRET") !== value("OAUTH_CONSENT_SECRET"),
        "OAUTH_CONSENT_SECRET",
      ),
    ],
    "Use separate OAuth and consent signing secrets for direct clients.",
  );
  add(
    "billing",
    [
      ...requireIf(origin(env.ADMETOS_BILLING_URL) && (!isPreview(env) || previewService(env.ADMETOS_BILLING_URL)), "ADMETOS_BILLING_URL"),
      ...requireIf(env.SCALAR_SHARED_WALLETS === "1", "SCALAR_SHARED_WALLETS"),
    ],
    "Verify wallet grants and enable shared funding for new organizations. Existing wallets need a separate reconciliation.",
  );
  add(
    "research",
    [
      ...requireIf(origin(env.RESEARCH_URL) && (!isPreview(env) || previewService(env.RESEARCH_URL)), "RESEARCH_URL"),
      ...requireIf(key32(value("SCALAR_RESEARCH_CACHE_KEY")), "SCALAR_RESEARCH_CACHE_KEY"),
    ],
    "Connect Admetos Research and use a dedicated 32-byte key for lead review. Test Treg under a separate allowance.",
  );
  add(
    "delivery",
    [
      ...requireIf(key32(env.MAILBOX_SECRET_KEY, true), "MAILBOX_SECRET_KEY"),
      ...requireIf(deliveryLanes(env) !== null, "SCALAR_DELIVERY_LANES"),
      ...requireIf(
        present("MAIL_OAUTH_STATE_SECRET") && value("MAIL_OAUTH_STATE_SECRET").length >= 16,
        "MAIL_OAUTH_STATE_SECRET",
      ),
    ],
    "Set the mailbox and connection secrets. Confirm a permitted sender, suppression and a genuine reply.",
  );
  for (const [id, name] of [
    ["events", "ADMETOS_WEBHOOK_SECRET_KEY"],
    ["research", "SCALAR_RESEARCH_CACHE_KEY"],
    ["delivery", "MAILBOX_SECRET_KEY"],
  ] as const) {
    const raw = value(name);
    if (!raw || !key32(raw, name === "MAILBOX_SECRET_KEY")) continue;
    const bytes = Buffer.from(raw, raw.length === 64 ? "hex" : "base64");
    const other = ["ADMETOS_WEBHOOK_SECRET_KEY", "SCALAR_RESEARCH_CACHE_KEY", "MAILBOX_SECRET_KEY"].find(
      (k) =>
        k !== name &&
        key32(value(k), k === "MAILBOX_SECRET_KEY") &&
        bytes.equals(Buffer.from(value(k), value(k).length === 64 ? "hex" : "base64")),
    );
    if (other)
      add(
        id,
        [name],
        "Use different keys for subscriptions, mail and research. Plan any rotation before changing stored records.",
      );
  }
  add(
    "assistant",
    missing("OPENAI_API_KEY"),
    "Configure the in-app assistant and verify it can read the correct organization.",
  );
  add(
    "live",
    requireIf(database(env.SCALAR_LIVE_POSTGRES_URL, true), "SCALAR_LIVE_POSTGRES_URL"),
    "Set a session connection to the same database. Test an update across two sessions with polling disabled.",
  );
  add(
    "registrar",
    missing("SCALAR_REGISTRAR_WORKSPACE", "SCALAR_REGISTRAR_ACCOUNT", "SCALAR_REGISTRAR_TOKEN"),
    "Scope the Cloudflare connection to one reviewed workspace. Verify a quote and the operator approval flow.",
  );
  add(
    "graph",
    [
      ...requireIf(validGraph(env.NEO4J_URI, env.NEO4J_DATABASE), "NEO4J_URI"),
      ...missing("NEO4J_USERNAME", "NEO4J_PASSWORD", "NEO4J_DATABASE"),
    ],
    "Configure a dedicated Aura database. Confirm retention, sharing and deletion before mirroring work.",
  );
  const chosen = value("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT")
    ? "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT"
    : "OTEL_EXPORTER_OTLP_ENDPOINT";
  const sampler = value("OTEL_TRACES_SAMPLER_ARG");
  add(
    "traces",
    [
      ...requireIf(secureHttp(value(chosen)) && traceDestination(env), chosen),
      ...requireIf(
        !value("OTEL_EXPORTER_OTLP_HEADERS") || traceDestination(env),
        "OTEL_EXPORTER_OTLP_HEADERS",
      ),
      ...requireIf(
        env.OTEL_TRACES_SAMPLER_ARG === undefined || (Number(sampler) > 0 && Number(sampler) <= 1),
        "OTEL_TRACES_SAMPLER_ARG",
      ),
    ],
    "Check the receiver URL and headers. The dedicated Worker requires Vercel production identity with no static headers. Verify a health span in the correct stage.",
  );
  const bad = new Set(issues.map((i) => i.id));
  const result = {} as DeploymentPlan["profiles"];
  for (const p of profileNames) {
    const missing = requirements(p).filter((r) => bad.has(r));
    result[p] = { configured: missing.length === 0, missing };
  }
  return { issues, profiles: result };
}
