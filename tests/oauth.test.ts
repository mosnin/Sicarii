// The signed client_id the old /api/oauth/register handed out. The consented
// server at /oauth/* still honours one by turning it into a client row, so
// reading it must accept only ids this deployment signed, of the client type.
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { SignJWT, type JWTPayload } from "jose";

import { clientRedirectUris } from "@/lib/oauth";

const SECRET = "test-secret";

function sign(payload: JWTPayload, secret = SECRET) {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("3600s")
    .sign(new TextEncoder().encode(secret));
}

beforeAll(() => {
  vi.stubEnv("MCP_OAUTH_SECRET", SECRET);
});

afterAll(() => {
  vi.unstubAllEnvs();
});

describe("signed client_id", () => {
  it("reads the redirect_uris out of a client_id this deployment signed", async () => {
    const uris = ["https://app.example.com/callback", "http://localhost:3000/cb"];
    expect(await clientRedirectUris(await sign({ typ: "client", redirect_uris: uris }))).toEqual(uris);
  });

  it("returns null for a random string", async () => {
    expect(await clientRedirectUris("not-a-jwt-at-all")).toBeNull();
    expect(await clientRedirectUris("")).toBeNull();
  });

  it("returns null for a client_id signed with another secret", async () => {
    const forged = await sign({ typ: "client", redirect_uris: ["https://evil.example/cb"] }, "another-secret");
    expect(await clientRedirectUris(forged)).toBeNull();
  });

  it("returns null for a token of another typ (typ confusion guard)", async () => {
    expect(await clientRedirectUris(await sign({ typ: "access", sub: "user_123" }))).toBeNull();
  });
});
