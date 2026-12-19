// The stateless OAuth layer under /api/oauth/* issued an MCP token to anyone
// who could get a signed-in person to open one link: anonymous registration
// accepted any redirect URI and /api/oauth/authorize minted a code with no
// consent screen. Only the consented server at /oauth/* may issue tokens now,
// so the old routes are gone and /api/mcp refuses the tokens they signed.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Nothing in the database: a credential can only succeed on its own merits.
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    {
      get: () =>
        new Proxy(
          {},
          { get: () => async () => null },
        ),
    },
  ),
}));

const SECRET = "legacy-oauth-test-secret";
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

beforeAll(() => vi.stubEnv("MCP_OAUTH_SECRET", SECRET));
afterAll(() => vi.unstubAllEnvs());

/** An access token exactly as /api/oauth/token used to sign it. */
function legacyAccessToken(sub: string): Promise<string> {
  return new SignJWT({ sub, typ: "access", scope: "mcp" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("3600s")
    .sign(new TextEncoder().encode(SECRET));
}

describe("the legacy /api/oauth layer", () => {
  it("has no routes left to answer", () => {
    for (const route of ["authorize", "register", "token"]) {
      expect(existsSync(path.join(root, "src/app/api/oauth", route, "route.ts"))).toBe(false);
    }
  });

  it("is not exempt from sign-in in the proxy", () => {
    const proxy = readFileSync(path.join(root, "src/proxy.ts"), "utf8");
    expect(proxy).not.toContain('"/api/oauth(.*)"');
  });

  it("cannot open the MCP server with a token it signed", async () => {
    const { POST } = await import("@/app/api/mcp/[transport]/route");
    const token = await legacyAccessToken("user_victim");
    const res = await POST(
      new Request("https://tryscalar.xyz/api/mcp/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "x-forwarded-for": "192.0.2.41",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } },
        }),
      }),
    );
    expect(res.status).toBe(401);
  });
});
