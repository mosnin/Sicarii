import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inspectSite } from "../scripts/release/inspect-site.mjs";
import { GET as registration } from "@/app/api/auth/admetos/manifest/route";
import { GET as oauth } from "@/app/oauth/metadata/authorization-server/route";
import { GET as resource } from "@/app/oauth/metadata/protected-resource/route";
import { SALES_PREVIEW as site } from "@/lib/deployment";
import published from "../public/.well-known/admetos-app.json";
import directory from "../public/.well-known/agent-skills/index.json";

const issuer = "https://accounts.stage.example";
const pins = { ...process.env, SCALAR_PREVIEW_ISSUER: issuer };

function gateway(extra: (path: string) => Response | undefined = () => undefined) {
  const paths: string[] = [];
  const request: typeof fetch = async (input, opts) => {
    const target = new URL(String(input));
    paths.push(target.pathname);
    if (
      target.origin !== site ||
      opts?.method !== "GET" ||
      opts?.credentials !== "omit" ||
      opts?.redirect !== "manual"
    )
      throw new Error("Only the selected origin with no session or redirect");
    const path = target.pathname;
    const replaced = extra(path);
    if (replaced) return replaced;
    if (path === "/.well-known/admetos-app.json") return registration();
    if (path === "/.well-known/oauth-protected-resource") return resource(new Request(target));
    if (path === "/.well-known/oauth-authorization-server" || path === "/.well-known/openid-configuration")
      return oauth(new Request(target));
    if (path.startsWith("/.well-known/")) {
      const local = path.replace("/skills/scalar-", "/agent-skills/scalar-");
      return new Response(readFileSync("public" + local));
    }
    if (path === "/sales") return Response.redirect(site + "/sign-in", 307);
    if (path === "/api/mcp/mcp")
      return new Response(null, {
        status: 401,
        headers: {
          "WWW-Authenticate": 'Bearer resource_metadata="' + site + '/.well-known/oauth-protected-resource"',
        },
      });
    if (path === "/api/health")
      return Response.json({ ok: false, configuration: { workspace: { configured: true, missing: [] } } });
    if (path === "/api/auth/admetos/login") {
      const jump = new URL(issuer + "/oauth2/authorize");
      jump.search = new URLSearchParams({
        client_id: "private-value",
        response_type: "code",
        scope: "openid profile email org:read",
        state: "private-state",
        nonce: "private-nonce",
        resource: "urn:admetos:app:scalar",
        redirect_uri: site + "/api/auth/admetos/callback",
        code_challenge_method: "S256",
        code_challenge: "d".repeat(43),
      }).toString();
      return new Response(null, {
        status: 303,
        headers: {
          location: jump.toString(),
          "set-cookie":
            "scalar_admetos_flow=private-cookie; Path=/api/auth/admetos; Secure; HttpOnly; SameSite=Lax",
        },
      });
    }
    throw Error("Unrecognized path");
  };
  return { request, paths };
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", site);
  vi.stubEnv("VERCEL_PROJECT_ID", undefined);
});
afterEach(() => vi.unstubAllEnvs());
describe("release inspection", () => {
  it("verifies both formats of every guide, exact declared tools and signed-out boundaries", async () => {
    const { request, paths } = gateway();
    const catalog = await inspectSite("preview", "discovery", request, pins);
    expect(catalog).toMatchObject({
      ok: true,
      tools: published.mcp.tools.length,
      skills: directory.skills.length,
    });
    expect(catalog.reviewPath).toMatch(/^\/operator\/scalar\?release=sha256%3A[0-9a-f]{64}$/);
    expect(new URL(catalog.reviewPath ?? "", issuer).searchParams.get("release")).toBe(
      catalog.manifestDigest,
    );
    expect(paths.filter((p) => p.endsWith("SKILL.md"))).toHaveLength(2 * directory.skills.length);
    expect(paths).not.toContain("/api/auth/admetos/login");
    const workspace = await inspectSite("preview", "workspace", request, pins);
    expect(workspace).toMatchObject({ ok: true, checks: { signIn: true, settings: true } });
    expect(workspace).not.toHaveProperty("reviewPath");
    expect(JSON.stringify(workspace)).not.toMatch(/private-|cookie|issuer|https:/);
  });
  it("never treats a healthy site, redirected guide or mixed issuer as release evidence", async () => {
    const { request, paths } = gateway((path) => {
      if (path === "/.well-known/admetos-app.json") return Response.json(published);
      if (path.endsWith("/SKILL.md")) return Response.redirect(issuer);
      if (path === "/api/health")
        return Response.json({
          ok: true,
          configuration: { workspace: { configured: false, missing: ["identity", "private-value"] } },
        });
      return undefined;
    });
    const result = await inspectSite("preview", "workspace", request, {
      ...pins,
      SCALAR_PREVIEW_ISSUER: "https://admetos.si",
    });
    expect(result).toMatchObject({
      ok: false,
      checks: { manifest: false, skills: false, settings: false, signIn: false },
      missing: ["identity"],
    });
    expect(JSON.stringify(result)).not.toContain("private-value");
    expect(paths).not.toContain("/");
  });
  it("rejects changed files and refuses unknown targets without network access", async () => {
    const { request, paths } = gateway((path) =>
      path === "/.well-known/skills/scalar-mcp-agent/SKILL.md" ? new Response("new contents") : undefined,
    );
    await expect(inspectSite("https://example.org", "discovery", request)).rejects.toThrow();
    await expect(inspectSite("preview", "other", request)).rejects.toThrow();
    expect(paths).toEqual([]);
    const changed = await inspectSite("preview", "discovery", request, pins);
    expect(changed.checks.skills).toBe(false);
    expect(changed).not.toHaveProperty("reviewPath");
  });
});
