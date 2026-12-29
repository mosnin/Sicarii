#!/usr/bin/env node
// Public, read-only deployment checks. Never follow a sign-in redirect,
// log a response body or print cookies, nonces or client identifiers.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import { SALES_PREVIEW, previewAccess, profileNames } from "../../src/lib/deployment.ts";

const local = (path) => readFileSync(new URL("../../public/.well-known/" + path, import.meta.url));
const published = JSON.parse(local("admetos-app.json"));
const directory = JSON.parse(local("agent-skills/index.json"));
const digest = (data) => "sha256:" + createHash("sha256").update(data).digest("hex");
const sites = new Map([
  ["preview", SALES_PREVIEW],
  ["production", published.homepage],
]);
const manifestPath = "/.well-known/admetos-app.json";
const resourcePath = "/.well-known/oauth-protected-resource";
const one = (query, key) => (query.getAll(key).length === 1 ? query.get(key) : null);
const arrayIs = (value, expected) =>
  Array.isArray(value) && isDeepStrictEqual([...value].sort(), [...expected].sort());

function validManifest(bytes, origin) {
  const app = JSON.parse(bytes);
  if (origin === published.homepage) return isDeepStrictEqual(app, published);
  if (
    app.homepage !== origin ||
    app.name !== "Scalar Preview" ||
    !app.description?.startsWith("Isolated sales preview.")
  )
    return false;
  if (bytes.includes(published.homepage)) return false;
  app.name = published.name;
  app.description = published.description;
  return isDeepStrictEqual(JSON.parse(JSON.stringify(app).replaceAll(origin, published.homepage)), published);
}

function correctLogin(res, origin, issuer) {
  if (res.status !== 303 || !issuer) return false;
  const target = new URL(res.headers.get("location"));
  if (
    target.origin !== issuer ||
    target.pathname !== "/oauth2/authorize" ||
    target.username ||
    target.password ||
    target.hash
  )
    return false;
  const cookie = res.headers.get("set-cookie") ?? "";
  const q = target.searchParams;
  return (
    /scalar_admetos_flow=.+/.test(cookie) &&
    /;\s*HttpOnly\b/i.test(cookie) &&
    /;\s*Secure\b/i.test(cookie) &&
    /;\s*SameSite=Lax\b/i.test(cookie) &&
    one(q, "response_type") === "code" &&
    one(q, "redirect_uri") === origin + "/api/auth/admetos/callback" &&
    one(q, "resource") === "urn:admetos:app:scalar" &&
    one(q, "code_challenge_method") === "S256" &&
    /^[A-Za-z0-9_-]{43}$/.test(one(q, "code_challenge") ?? "") &&
    !!one(q, "client_id") &&
    !!one(q, "nonce") &&
    !!one(q, "state") &&
    arrayIs(one(q, "scope")?.split(" "), ["openid", "profile", "email", "org:read"])
  );
}

async function readBytes(res) {
  if (res.status !== 200 || !res.body || Number(res.headers.get("content-length")) > 65536) {
    await res.body?.cancel();
    throw Error("Response unavailable");
  }
  let size = 0;
  const chunks = [];
  for await (const part of res.body) {
    size += part.byteLength;
    if (size > 65536) throw Error("Oversize response");
    chunks.push(part);
  }
  return Buffer.concat(chunks);
}

export async function inspectSite(site, profile = "discovery", request = fetch, env = process.env) {
  const origin = sites.get(site);
  if (!origin || (profile !== "discovery" && !profileNames.includes(profile)))
    throw Error("Invalid site or profile");
  /** @type {string | undefined} */
  let manifestDigest;
  const report = {
    site,
    profile,
    asOf: new Date().toISOString(),
    checks: /** @type {Record<string, boolean>} */ ({}),
    tools: 0,
    skills: 0,
    missing: /** @type {string[]} */ ([]),
    ok: false,
  };
  const get = (path) =>
    request(origin + path, {
      method: "GET",
      redirect: "manual",
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
  const bytes = async (path) => readBytes(await get(path));
  const json = async (path) => JSON.parse(await bytes(path));
  const check = async (key, run) => {
    try {
      report.checks[key] = (await run()) === true;
    } catch {
      report.checks[key] = false;
    }
  };
  const expectedIssuer =
    site === "production"
      ? (env.ADMETOS_ISSUER?.trim() || "https://admetos.si").replace(/\/$/, "")
      : previewAccess({
            NEXT_PUBLIC_APP_URL: origin,
            SCALAR_PREVIEW_ISSUER: env.SCALAR_PREVIEW_ISSUER,
            ADMETOS_ISSUER: env.SCALAR_PREVIEW_ISSUER,
          })
        ? env.SCALAR_PREVIEW_ISSUER.trim().replace(/\/$/, "")
        : undefined;
  await check("manifest", async () => {
    const data = await bytes(manifestPath);
    if (!validManifest(data, origin)) return false;
    report.tools = published.mcp.tools.length;
    manifestDigest = digest(data);
    return true;
  });
  await check("skills", async () => {
    const pending = [];
    for (const dir of ["agent-skills", "skills"]) {
      const path = "/.well-known/" + dir + "/";
      if (!isDeepStrictEqual(await json(path + "index.json"), JSON.parse(local(dir + "/index.json"))))
        return false;
      for (const skill of directory.skills) pending.push({ skill, path: path + skill.name + "/SKILL.md" });
    }
    // Fetch only repository-known names. A remote index cannot add targets.
    const worker = async () => {
      while (pending.length) {
        const { skill, path } = pending.pop();
        if (digest(await bytes(path)) !== skill.digest) throw Error("Digest mismatch");
      }
    };
    const results = await Promise.allSettled(Array.from({ length: 4 }, worker));
    if (results.some((r) => r.status === "rejected")) return false;
    report.skills = directory.skills.length;
    return true;
  });
  await check("workspaceGuard", async () => {
    const res = await get("/sales");
    await res.body?.cancel();
    const to = new URL(res.headers.get("location"), origin);
    return [302, 303, 307].includes(res.status) && to.origin === origin && to.pathname === "/sign-in";
  });
  await check("mcpGuard", async () => {
    const res = await get("/api/mcp/mcp");
    await res.body?.cancel();
    const hint = res.headers.get("www-authenticate") ?? "";
    return (
      res.status === 401 &&
      hint.startsWith("Bearer ") &&
      hint.includes('resource_metadata="' + origin + resourcePath + '"')
    );
  });
  await check("oauth", async () => {
    const resource = await json(resourcePath);
    if (
      resource.resource !== origin + "/api/mcp/mcp" ||
      !arrayIs(resource.authorization_servers, [origin]) ||
      !arrayIs(resource.scopes_supported, ["mcp"])
    )
      return false;
    const auth = await json("/.well-known/oauth-authorization-server");
    const oidc = await json("/.well-known/openid-configuration");
    return (
      isDeepStrictEqual(auth, oidc) &&
      auth.issuer === origin &&
      auth.authorization_endpoint === origin + "/oauth/authorize" &&
      auth.token_endpoint === origin + "/oauth/token" &&
      auth.registration_endpoint === origin + "/oauth/register" &&
      auth.client_id_metadata_document_supported === true &&
      auth.authorization_response_iss_parameter_supported === true &&
      arrayIs(auth.token_endpoint_auth_methods_supported, ["none"]) &&
      arrayIs(auth.code_challenge_methods_supported, ["S256"])
    );
  });
  if (profile !== "discovery") {
    await check("settings", async () => {
      const record = (await json("/api/health")).configuration?.[profile];
      if (!Array.isArray(record?.missing)) return false;
      const known = [
        "database",
        "limits",
        "identity",
        "origin",
        "isolation",
        "events",
        "jobs",
        "oauth",
        "billing",
        "research",
        "delivery",
        "assistant",
        "traces",
        "live",
        "registrar",
        "graph",
      ];
      report.missing = known.filter((name) => record.missing.includes(name));
      return record.configured === true && record.missing.length === 0;
    });
    await check("signIn", async () => {
      const start = await get("/api/auth/admetos/login");
      await start.body?.cancel();
      return correctLogin(start, origin, expectedIssuer);
    });
  }
  report.ok = Object.values(report.checks).every(Boolean);
  // A relative path preserves the operator's independent choice of issuer.
  // Hold it back on any incomplete discovery check or failed skill digest.
  const ready = report.ok && profile === "discovery";
  return {
    ...report,
    ...(manifestDigest ? { manifestDigest } : {}),
    ...(ready && manifestDigest
      ? { reviewPath: "/operator/scalar?release=" + encodeURIComponent(manifestDigest) }
      : {}),
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [site, profile, ...rest] = process.argv.slice(2);
  try {
    if (rest.length) throw Error("Extra arguments");
    const result = await inspectSite(site, profile);
    console.log(JSON.stringify(result));
    process.exitCode = result.ok ? 0 : 1;
  } catch {
    console.error(
      "Usage: pnpm release:check <preview|production> [discovery|" + profileNames.join("|") + "]",
    );
    process.exitCode = 2;
  }
}
