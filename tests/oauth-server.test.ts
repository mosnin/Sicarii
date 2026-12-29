// The OAuth 2.1 authorization server (/oauth/*). These are the security
// properties that must never regress:
//   1. PKCE S256 is verified, and a wrong verifier buys nothing.
//   2. An authorization code is single use; replaying one revokes the grant.
//   3. Refresh tokens rotate on every use.
//   4. Replaying a rotated refresh token revokes the whole family.
//   5. redirect_uri is matched byte for byte at the token endpoint too.
//   6. Revocation is idempotent and always answers 200 (RFC 7009).
//   7. userinfo refuses a missing, revoked or under-scoped token.
//   8. Every authorization response names the issuer the metadata advertises (RFC 9207).
//
//   9. A workspace grant stops working once its person leaves the workspace.
//
// Prisma is faked in memory so the suite runs with no database.

import { describe, it, expect, beforeEach, beforeAll, afterAll, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";

/* ---------------------------- in-memory Prisma ---------------------------- */

type Row = Record<string, unknown>;

const store: Record<string, Row[]> = {
  oauthClient: [],
  oauthGrant: [],
  oauthAuthCode: [],
  oauthToken: [],
  user: [],
  teamMember: [],
};

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (value === null) return row[key] === null || row[key] === undefined;
    return row[key] === value;
  });
}

function table(name: string) {
  const rows = () => store[name];
  return {
    findUnique: vi.fn(async ({ where, include }: { where: Row; include?: Row }) => {
      // Compound unique keys arrive as a single nested object.
      const flat: Row = {};
      for (const [key, value] of Object.entries(where)) {
        if (value && typeof value === "object") Object.assign(flat, value as Row);
        else flat[key] = value;
      }
      const row = rows().find((r) => matches(r, flat));
      if (!row) return null;
      return include ? hydrate(row, include) : { ...row };
    }),
    create: vi.fn(async ({ data }: { data: Row }) => {
      const row: Row = {
        id: randomUUID(),
        createdAt: new Date(),
        updatedAt: new Date(),
        disabledAt: null,
        revokedAt: null,
        revokedReason: null,
        consumedAt: null,
        rotatedAt: null,
        lastUsedAt: null,
        resource: null,
        ...data,
      };
      rows().push(row);
      return { ...row };
    }),
    createMany: vi.fn(async ({ data }: { data: Row[] }) => {
      for (const item of data) {
        rows().push({
          id: randomUUID(),
          createdAt: new Date(),
          revokedAt: null,
          rotatedAt: null,
          lastUsedAt: null,
          resource: null,
          ...item,
        });
      }
      return { count: data.length };
    }),
    update: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const row = rows().find((r) => matches(r, where));
      if (row) Object.assign(row, data);
      return row ? { ...row } : null;
    }),
    updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const hits = rows().filter((r) => matches(r, where));
      for (const row of hits) Object.assign(row, data);
      return { count: hits.length };
    }),
  };
}

function hydrate(row: Row, include: Row): Row {
  const out: Row = { ...row };
  if (include.grant) {
    const grant = store.oauthGrant.find((g) => g.id === row.grantId);
    if (grant) {
      const nested = (include.grant as Row)?.include as Row | undefined;
      out.grant = nested?.client
        ? { ...grant, client: { ...store.oauthClient.find((c) => c.id === grant.clientRowId) } }
        : { ...grant };
    }
  }
  return out;
}

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction<T>(fn: (tx: unknown) => T) { return fn(this); },
    $executeRaw: async () => 0,
    oauthClient: table("oauthClient"),
    oauthGrant: table("oauthGrant"),
    oauthAuthCode: table("oauthAuthCode"),
    oauthToken: table("oauthToken"),
    user: table("user"),
    teamMember: table("teamMember"),
    apiKey: table("apiKey"),
  },
}));

// The PostgreSQL suite exercises the joined access query. This in-memory
// fixture supplies the same columns for protocol-level tests.
vi.mock("@/lib/oauth-client/access", () => ({
  accessSnapshot: async (tokenHash: string) => {
    const token = store.oauthToken.find((t) => t.tokenHash === tokenHash);
    const grant = store.oauthGrant.find((g) => g.id === token?.grantId);
    const client = store.oauthClient.find((c) => c.id === grant?.clientRowId);
    if (!token || !grant || !client) return;
    const member = store.teamMember.find((m) => m.userId === grant.userId && m.workspaceId === grant.accountId);
    return {
      ...token, tokenId: token.id, accountId: grant.accountId, userId: grant.userId,
      grantRevokedAt: grant.revokedAt, clientId: client.clientId, disabledAt: client.disabledAt,
      clientName: grant.reviewedName ?? client.name, workspaceRole: member?.role ?? null,
      workspaceIssuer: null, endedAt: null, erasedAt: null,
    };
  },
}));

// The consent decision asks who is signed in; each test says.
const session = vi.hoisted(() => ({ actorId: null as string | null }));
vi.mock("@/lib/auth-utils", () => ({
  getAuthContextOrNull: async () => (session.actorId ? { actor: { id: session.actorId }, account: { id: session.actorId } } : null),
}));

import {
  AUTH_CODE_TTL_SECONDS,
  authenticateOauthAccessToken,
  exchangeAuthorizationCode,
  hashSecret,
  issueAuthorizationCode,
  matchRedirectUri,
  narrowScopes,
  registerClient,
  revokeByPresentedToken,
  rotateRefreshToken,
  signConsentTicket,
  verifyConsentTicket,
  verifyPkceS256,
} from "@/lib/oauth-server";
import { POST as registerRoute } from "@/app/oauth/register/route";
import { POST as revokeRoute } from "@/app/oauth/revoke/route";
import { POST as decideRoute } from "@/app/oauth/authorize/decide/route";
import { GET as authorizationServerMetadata } from "@/app/oauth/metadata/authorization-server/route";
import { GET as userinfoRoute } from "@/app/oauth/userinfo/route";
import { workspaceDisplayName } from "@/lib/workspace";

/* --------------------------------- fixtures -------------------------------- */

const REDIRECT_URI = "https://client.example.com/callback";
const VERIFIER = "a".repeat(64);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");

async function seedClient(scopes = ["openid", "profile", "crm:read"]) {
  return registerClient({ name: "Test client", redirectUris: [REDIRECT_URI], scopes });
}

async function seedUser() {
  const id = randomUUID();
  store.user.push({
    id,
    clerkId: `user_${id}`,
    email: "ana@example.com",
    firstName: "Ana",
    lastName: "Ruiz",
    imageUrl: null,
    accountType: "user",
    updatedAt: new Date(),
  });
  return id;
}

/** A team workspace row the human belongs to, the way resolveWorkspace mirrors it. */
async function seedWorkspace(userId: string, row?: Partial<Row>) {
  const id = randomUUID();
  store.user.push({
    id,
    clerkId: `org_${id}`,
    email: "",
    firstName: null,
    lastName: null,
    imageUrl: null,
    accountType: "workspace",
    workspaceName: "Ruiz Dental",
    updatedAt: new Date(),
    ...row,
  });
  store.teamMember.push({ id: randomUUID(), workspaceId: id, userId, role: "admin" });
  return id;
}

async function approvedCode(opts?: {
  scopes?: string[];
  clientScopes?: string[];
  workspace?: Partial<Row>;
}) {
  const client = await seedClient(opts?.clientScopes);
  const userId = await seedUser();
  const accountId = opts?.workspace ? await seedWorkspace(userId, opts.workspace) : userId;
  const scopes = opts?.scopes ?? ["openid", "profile", "crm:read"];
  const code = await issueAuthorizationCode({
    clientRowId: client.rowId,
    userId,
    accountId,
    scopes,
    redirectUri: REDIRECT_URI,
    codeChallenge: CHALLENGE,
    resource: null,
  });
  return { client, userId, code, scopes };
}

function form(fields: Record<string, string>): Request {
  return new Request("https://tryscalar.xyz/oauth/revoke", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  });
}

beforeAll(() => vi.stubEnv("OAUTH_CONSENT_SECRET", "consent-test-secret"));
afterAll(() => vi.unstubAllEnvs());

beforeEach(() => {
  for (const key of Object.keys(store)) store[key] = [];
});

/* ---------------------------------- tests ---------------------------------- */

describe("PKCE S256", () => {
  it("accepts the matching verifier and refuses everything else", () => {
    expect(verifyPkceS256(VERIFIER, CHALLENGE)).toBe(true);
    expect(verifyPkceS256("b".repeat(64), CHALLENGE)).toBe(false);
    expect(verifyPkceS256(VERIFIER, "not-a-challenge")).toBe(false);
    expect(verifyPkceS256("", CHALLENGE)).toBe(false);
    // Too short / too long verifiers are out of spec and refused.
    expect(verifyPkceS256("short", CHALLENGE)).toBe(false);
    expect(verifyPkceS256("a".repeat(200), CHALLENGE)).toBe(false);
  });

  it("refuses a plain-style challenge (the verifier used as its own challenge)", () => {
    expect(verifyPkceS256(VERIFIER, VERIFIER)).toBe(false);
  });

  it("refuses the exchange when the verifier does not match, and keeps the code unspent", async () => {
    const { client, code } = await approvedCode();

    const wrong = await exchangeAuthorizationCode({
      code,
      codeVerifier: "b".repeat(64),
      clientId: client.clientId,
      redirectUri: REDIRECT_URI,
      resource: null,
    });
    expect(wrong.ok).toBe(false);
    if (wrong.ok) return;
    expect(wrong.error).toBe("invalid_grant");
    expect(wrong.revoked).toBeUndefined();

    // The legitimate client, holding the real verifier, still succeeds.
    const right = await exchangeAuthorizationCode({
      code,
      codeVerifier: VERIFIER,
      clientId: client.clientId,
      redirectUri: REDIRECT_URI,
      resource: null,
    });
    expect(right.ok).toBe(true);
  });
});

describe("redirect_uri matching", () => {
  it("matches byte for byte, never by prefix or trailing slash", () => {
    const registered = [REDIRECT_URI];
    expect(matchRedirectUri(registered, REDIRECT_URI)).toBe(true);
    expect(matchRedirectUri(registered, `${REDIRECT_URI}/`)).toBe(false);
    expect(matchRedirectUri(registered, `${REDIRECT_URI}?x=1`)).toBe(false);
    expect(matchRedirectUri(registered, "https://client.example.com.evil.test/callback")).toBe(false);
    expect(matchRedirectUri(registered, null)).toBe(false);
  });

  it("refuses the exchange when the redirect_uri differs from the bound one", async () => {
    const { client, code } = await approvedCode();
    const result = await exchangeAuthorizationCode({
      code,
      codeVerifier: VERIFIER,
      clientId: client.clientId,
      redirectUri: "https://client.example.com/callback2",
      resource: null,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("invalid_grant");
    expect(result.description).toMatch(/redirect_uri/);
  });
});

describe("authorization code", () => {
  it("issues a token pair once and revokes the grant when the code is replayed", async () => {
    const { client, code, scopes } = await approvedCode();

    const first = await exchangeAuthorizationCode({
      code,
      codeVerifier: VERIFIER,
      clientId: client.clientId,
      redirectUri: REDIRECT_URI,
      resource: null,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.tokens.token_type).toBe("Bearer");
    expect(first.tokens.expires_in).toBeGreaterThan(0);
    expect(first.tokens.expires_in).toBeLessThanOrEqual(86400);
    expect(first.tokens.scope).toBe(scopes.join(" "));
    expect(first.tokens.refresh_token).toBeTruthy();

    const replay = await exchangeAuthorizationCode({
      code,
      codeVerifier: VERIFIER,
      clientId: client.clientId,
      redirectUri: REDIRECT_URI,
      resource: null,
    });
    expect(replay.ok).toBe(false);
    if (replay.ok) return;
    expect(replay.status).toBe(400);
    expect(replay.error).toBe("invalid_grant");
    expect(replay.revoked).toBe("authorization_code_replay_revoked");

    // Every token the grant produced is dead, so the leaked code bought nothing.
    const refreshAfter = await rotateRefreshToken({
      refreshToken: first.tokens.refresh_token,
      clientId: client.clientId,
      resource: null,
    });
    expect(refreshAfter.ok).toBe(false);
  });

  it("stores the code only as a hash", async () => {
    const { code } = await approvedCode();
    const stored = store.oauthAuthCode[0];
    expect(stored.codeHash).toBe(hashSecret(code));
    expect(JSON.stringify(store.oauthAuthCode)).not.toContain(code);
  });

  it("refuses an expired code", async () => {
    const { client, code } = await approvedCode();
    const stored = store.oauthAuthCode[0];
    stored.expiresAt = new Date(Date.now() - AUTH_CODE_TTL_SECONDS * 1000);
    const result = await exchangeAuthorizationCode({
      code,
      codeVerifier: VERIFIER,
      clientId: client.clientId,
      redirectUri: REDIRECT_URI,
      resource: null,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.description).toMatch(/expired/i);
  });

  it("refuses a code presented by a different client", async () => {
    const { code } = await approvedCode();
    const other = await seedClient();
    const result = await exchangeAuthorizationCode({
      code,
      codeVerifier: VERIFIER,
      clientId: other.clientId,
      redirectUri: REDIRECT_URI,
      resource: null,
    });
    expect(result.ok).toBe(false);
  });
});

describe("refresh token rotation", () => {
  it("hands back a new refresh token and retires the old one", async () => {
    const { client, code } = await approvedCode();
    const first = await exchangeAuthorizationCode({
      code,
      codeVerifier: VERIFIER,
      clientId: client.clientId,
      redirectUri: REDIRECT_URI,
      resource: null,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const rotated = await rotateRefreshToken({
      refreshToken: first.tokens.refresh_token,
      clientId: client.clientId,
      resource: null,
    });
    expect(rotated.ok).toBe(true);
    if (!rotated.ok) return;
    expect(rotated.tokens.refresh_token).not.toBe(first.tokens.refresh_token);
    expect(rotated.tokens.access_token).not.toBe(first.tokens.access_token);
    expect(rotated.tokens.scope).toBe(first.tokens.scope);

    // The successor keeps working: rotation is not a one shot.
    const again = await rotateRefreshToken({
      refreshToken: rotated.tokens.refresh_token,
      clientId: client.clientId,
      resource: null,
    });
    expect(again.ok).toBe(true);
  });

  it("revokes the whole family when a rotated refresh token is replayed", async () => {
    const { client, code, scopes } = await approvedCode();
    const first = await exchangeAuthorizationCode({
      code,
      codeVerifier: VERIFIER,
      clientId: client.clientId,
      redirectUri: REDIRECT_URI,
      resource: null,
    });
    if (!first.ok) throw new Error("expected the first exchange to succeed");

    const rotated = await rotateRefreshToken({
      refreshToken: first.tokens.refresh_token,
      clientId: client.clientId,
      resource: null,
    });
    if (!rotated.ok) throw new Error("expected rotation to succeed");

    // The thief presents the token the legitimate client already rotated past.
    const replay = await rotateRefreshToken({
      refreshToken: first.tokens.refresh_token,
      clientId: client.clientId,
      resource: null,
    });
    expect(replay.ok).toBe(false);
    if (replay.ok) return;
    expect(replay.status).toBe(400);
    expect(replay.error).toBe("invalid_grant");
    expect(replay.revoked).toBe("refresh_token_replay_revoked");
    expect(replay.scope).toBe(scopes.join(" "));

    // And the successor the legitimate client holds is dead too: the family is
    // gone, so the person reconnects instead of sharing a line with a thief.
    const successor = await rotateRefreshToken({
      refreshToken: rotated.tokens.refresh_token,
      clientId: client.clientId,
      resource: null,
    });
    expect(successor.ok).toBe(false);
  });

  it("stores refresh tokens only as hashes", async () => {
    const { client, code } = await approvedCode();
    const first = await exchangeAuthorizationCode({
      code,
      codeVerifier: VERIFIER,
      clientId: client.clientId,
      redirectUri: REDIRECT_URI,
      resource: null,
    });
    if (!first.ok) throw new Error("expected the exchange to succeed");
    const serialized = JSON.stringify(store.oauthToken);
    expect(serialized).not.toContain(first.tokens.access_token);
    expect(serialized).not.toContain(first.tokens.refresh_token);
    expect(store.oauthToken.some((t) => t.tokenHash === hashSecret(first.tokens.access_token))).toBe(true);
  });
});

describe("revocation", () => {
  it("answers 200 with an empty body, twice, and for a token that never existed", async () => {
    const { client, code } = await approvedCode();
    const first = await exchangeAuthorizationCode({
      code,
      codeVerifier: VERIFIER,
      clientId: client.clientId,
      redirectUri: REDIRECT_URI,
      resource: null,
    });
    if (!first.ok) throw new Error("expected the exchange to succeed");

    if (!first.tokens.refresh_token) throw new Error("This registration includes refresh tokens");
    const one = await revokeRoute(form({ client_id: client.clientId, token: first.tokens.refresh_token }));
    expect(one.status).toBe(200);
    expect(await one.text()).toBe("");

    const two = await revokeRoute(form({ client_id: client.clientId, token: first.tokens.refresh_token }));
    expect(two.status).toBe(200);

    const unknown = await revokeRoute(form({ client_id: client.clientId, token: "sco_rt_nope" }));
    expect(unknown.status).toBe(200);

    // Revoking the refresh token takes the access token with it.
    const after = await rotateRefreshToken({
      refreshToken: first.tokens.refresh_token,
      clientId: client.clientId,
      resource: null,
    });
    expect(after.ok).toBe(false);
  });

  it("ignores a revocation from a client the token was not issued to", async () => {
    const { client, code } = await approvedCode();
    const first = await exchangeAuthorizationCode({
      code,
      codeVerifier: VERIFIER,
      clientId: client.clientId,
      redirectUri: REDIRECT_URI,
      resource: null,
    });
    if (!first.ok) throw new Error("expected the exchange to succeed");
    const other = await seedClient();

    if (!first.tokens.refresh_token) throw new Error("This registration includes refresh tokens");
    await revokeByPresentedToken(first.tokens.refresh_token, other.clientId);
    const stillWorks = await rotateRefreshToken({
      refreshToken: first.tokens.refresh_token,
      clientId: client.clientId,
      resource: null,
    });
    expect(stillWorks.ok).toBe(true);
  });
});

describe("userinfo", () => {
  function bearer(token?: string): Request {
    return new Request("https://tryscalar.xyz/oauth/userinfo", {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
  }

  async function accessTokenWith(scopes: string[], workspace?: Partial<Row>) {
    const { client, code } = await approvedCode({ scopes, clientScopes: scopes, workspace });
    const result = await exchangeAuthorizationCode({
      code,
      codeVerifier: VERIFIER,
      clientId: client.clientId,
      redirectUri: REDIRECT_URI,
      resource: null,
    });
    if (!result.ok) throw new Error("expected the exchange to succeed");
    return { token: result.tokens.access_token, client };
  }

  it("refuses a request with no bearer token", async () => {
    const res = await userinfoRoute(bearer());
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("invalid_token");
  });

  it("refuses an unknown token", async () => {
    const res = await userinfoRoute(bearer("sco_at_definitely-not-real"));
    expect(res.status).toBe(401);
  });

  it("returns standard claims plus the workspace the token reads", async () => {
    const { token, client } = await accessTokenWith(["openid", "profile", "email"]);
    const res = await userinfoRoute(bearer(token));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.sub).toBe(store.user[0].id);
    expect(body.name).toBe("Ana Ruiz");
    expect(body.email).toBe("ana@example.com");
    expect(body.client_id).toBe(client.clientId);
    expect(body.workspace).toMatchObject({ id: store.user[0].id, type: "personal", role: "owner" });
    // A personal token names no organization: agent clients read the absence
    // as "choose a workspace".
    expect(body).not.toHaveProperty("org_id");
    expect(body).not.toHaveProperty("org_name");
  });

  it("names the workspace flat as org_id / org_name when the token is bound to one", async () => {
    const { token } = await accessTokenWith(["openid", "profile"], {});
    const res = await userinfoRoute(bearer(token));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    const workspaceId = store.user[1].id;
    expect(body.sub).toBe(store.user[0].id);
    expect(body.org_id).toBe(workspaceId);
    expect(body.org_name).toBe("Ruiz Dental");
    expect(body.workspace).toEqual({
      id: workspaceId,
      name: "Ruiz Dental",
      type: "workspace",
      role: "admin",
    });
  });

  it("falls back to the legacy firstName, then a generic label, for a workspace with no stored name", async () => {
    const legacy = await accessTokenWith(["openid"], { workspaceName: null, firstName: "Old Org" });
    const legacyBody = (await (await userinfoRoute(bearer(legacy.token))).json()) as Record<string, unknown>;
    expect(legacyBody.org_name).toBe("Old Org");

    const bare = await accessTokenWith(["openid"], { workspaceName: null });
    const bareBody = (await (await userinfoRoute(bearer(bare.token))).json()) as Record<string, unknown>;
    expect(bareBody.org_name).toBe("Team workspace");
  });

  it("omits email when the token was not granted the email scope", async () => {
    const { token } = await accessTokenWith(["openid", "profile"]);
    const res = await userinfoRoute(bearer(token));
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.email).toBeUndefined();
    expect(body.name).toBe("Ana Ruiz");
  });

  it("refuses a token that holds neither openid nor profile", async () => {
    const { token } = await accessTokenWith(["crm:read"]);
    const res = await userinfoRoute(bearer(token));
    expect(res.status).toBe(403);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.error).toBe("insufficient_scope");
  });

  it("refuses a token whose grant was revoked", async () => {
    const { token, client } = await accessTokenWith(["openid", "profile"]);
    await revokeRoute(form({ client_id: client.clientId, token }));
    const res = await userinfoRoute(bearer(token));
    expect(res.status).toBe(401);
  });
});

describe("leaving a workspace", () => {
  async function workspaceTokens() {
    const { client, code, userId } = await approvedCode({ workspace: {} });
    const result = await exchangeAuthorizationCode({
      code,
      codeVerifier: VERIFIER,
      clientId: client.clientId,
      redirectUri: REDIRECT_URI,
      resource: null,
    });
    if (!result.ok) throw new Error("expected the exchange to succeed");
    const workspaceId = store.user[1].id as string;
    const leave = () => {
      store.teamMember = store.teamMember.filter((m) => !(m.workspaceId === workspaceId && m.userId === userId));
    };
    return { client, tokens: result.tokens, leave };
  }

  it("keeps a workspace token working while the person is a member", async () => {
    const { tokens } = await workspaceTokens();
    expect(await authenticateOauthAccessToken(tokens.access_token)).not.toBeNull();
  });

  it("reports the approver's current role in the workspace, read on every request", async () => {
    const { tokens } = await workspaceTokens();
    expect((await authenticateOauthAccessToken(tokens.access_token))?.workspaceRole).toBe("admin");
    const workspaceId = store.user[1].id as string;
    for (const m of store.teamMember) if (m.workspaceId === workspaceId) m.role = "member";
    expect((await authenticateOauthAccessToken(tokens.access_token))?.workspaceRole).toBe("member");
  });

  it("reports no workspace role for a personal grant", async () => {
    const { client, code } = await approvedCode();
    const result = await exchangeAuthorizationCode({
      code,
      codeVerifier: VERIFIER,
      clientId: client.clientId,
      redirectUri: REDIRECT_URI,
      resource: null,
    });
    if (!result.ok) throw new Error("expected the exchange to succeed");
    const ctx = await authenticateOauthAccessToken(result.tokens.access_token);
    expect(ctx).not.toBeNull();
    expect(ctx?.workspaceRole).toBeNull();
  });

  it("refuses the access token and revokes the grant once the person is removed", async () => {
    const { tokens, leave } = await workspaceTokens();
    leave();
    expect(await authenticateOauthAccessToken(tokens.access_token)).toBeNull();
    expect(store.oauthGrant[0].revokedAt).toBeInstanceOf(Date);
    expect(store.oauthGrant[0].revokedReason).toBe("membership_ended");
  });

  it("refuses to rotate the refresh token once the person is removed", async () => {
    const { client, tokens, leave } = await workspaceTokens();
    leave();
    const rotated = await rotateRefreshToken({ refreshToken: tokens.refresh_token, clientId: client.clientId, resource: null });
    expect(rotated.ok).toBe(false);
    if (rotated.ok) return;
    expect(rotated.error).toBe("invalid_grant");
    expect(store.oauthGrant[0].revokedAt).toBeInstanceOf(Date);
  });

  it("refuses to exchange a code once the person is removed", async () => {
    const { client, code, userId } = await approvedCode({ workspace: {} });
    store.teamMember = store.teamMember.filter((m) => m.userId !== userId);
    const result = await exchangeAuthorizationCode({
      code,
      codeVerifier: VERIFIER,
      clientId: client.clientId,
      redirectUri: REDIRECT_URI,
      resource: null,
    });
    expect(result.ok).toBe(false);
    expect(store.oauthToken).toHaveLength(0);
  });
});

describe("workspaceDisplayName", () => {
  it("prefers the organization name, then firstName, and is never empty", () => {
    expect(workspaceDisplayName({ workspaceName: "Ruiz Dental", firstName: "x" })).toBe("Ruiz Dental");
    expect(workspaceDisplayName({ workspaceName: null, firstName: "Old Org" })).toBe("Old Org");
    expect(workspaceDisplayName({ workspaceName: "", firstName: null })).toBe("Team workspace");
  });
});

describe("scopes", () => {
  it("never grants a scope the client is not allowed, or one this server does not know", () => {
    expect(narrowScopes(["openid", "crm:write", "admin"], ["openid", "crm:read"])).toEqual(["openid"]);
    expect(narrowScopes(["not-a-scope"], ["openid"])).toEqual([]);
    expect(narrowScopes(["mcp"], [])).toEqual([]);
  });
});

describe("consent ticket", () => {
  const ticket = {
    userId: "usr_1",
    clientRowId: "cli_1",
    redirectUri: REDIRECT_URI,
    scopes: ["openid"],
    codeChallenge: CHALLENGE,
    state: "xyz",
  };

  it("round-trips a ticket it signed", () => {
    const signed = signConsentTicket(ticket);
    expect(verifyConsentTicket(signed)).toMatchObject(ticket);
  });

  it("refuses a tampered or forged ticket", () => {
    const signed = signConsentTicket(ticket);
    const [body, sig] = signed.split(".");
    const tampered = `${Buffer.from(
      JSON.stringify({ ...ticket, userId: "usr_2", exp: Math.floor(Date.now() / 1000) + 60 }),
    ).toString("base64url")}.${sig}`;
    expect(verifyConsentTicket(tampered)).toBeNull();
    expect(verifyConsentTicket(`${body}.deadbeef`)).toBeNull();
    expect(verifyConsentTicket("garbage")).toBeNull();
    expect(verifyConsentTicket(null)).toBeNull();
  });

  it("refuses an expired ticket", () => {
    const signed = signConsentTicket(ticket, Date.now() - 60 * 60 * 1000);
    expect(verifyConsentTicket(signed)).toBeNull();
  });
});

describe("issuer identification (RFC 9207)", () => {
  const ISSUER = "https://tryscalar.xyz";

  async function decide(decision: "approve" | "deny") {
    const client = await seedClient();
    const userId = await seedUser();
    session.actorId = userId;
    const ticket = signConsentTicket({ userId, clientRowId: client.rowId, redirectUri: REDIRECT_URI, scopes: ["openid"], codeChallenge: CHALLENGE, state: "xyz" });
    const res = await decideRoute(
      new Request(`${ISSUER}/oauth/authorize/decide`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ ticket, decision, accountId: userId }).toString(),
      }),
    );
    session.actorId = null;
    expect(res.status).toBe(303);
    return new URL(res.headers.get("location")!);
  }

  it("is advertised by the metadata, whose issuer is this origin", async () => {
    const meta = await (await authorizationServerMetadata(new Request(`${ISSUER}/.well-known/oauth-authorization-server`))).json();
    expect(meta.authorization_response_iss_parameter_supported).toBe(true);
    expect(meta.issuer).toBe(ISSUER);
  });

  it("names the issuer beside an approved code", async () => {
    const back = await decide("approve");
    expect(back.searchParams.get("code")).toBeTruthy();
    expect(back.searchParams.get("state")).toBe("xyz");
    expect(back.searchParams.get("iss")).toBe(ISSUER);
  });

  it("names the issuer beside a refusal", async () => {
    const back = await decide("deny");
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.get("iss")).toBe(ISSUER);
  });
});

describe("public dynamic registration", () => {
  const send = (body: unknown) => registerRoute(new Request("https://sales.fixture.test/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
  const base = { client_name: "Editor", redirect_uris: [REDIRECT_URI] };
  it("permits explicit MCP consent after registration and honors a code-only request", async () => {
    const response = await send({ ...base, grant_types: ["authorization_code"] });
    expect(response.status).toBe(201);
    const client = await response.json();
    expect(client.grant_types).toEqual(["authorization_code"]);
    expect(client.scope.split(" ")).toContain("mcp");
    const limited = await (await send({ ...base, scope: "profile" })).json();
    expect(limited.scope).toBe("profile");
  });
  it("rejects unsupported clients without creating a partial registration", async () => {
    for (const bad of [
      null,
      { ...base, scope: "unknown" },
      { ...base, client_name: "A\u202e" },
      { ...base, redirect_uris: [REDIRECT_URI, REDIRECT_URI + "#"] },
      { ...base, token_endpoint_auth_method: "client_secret_basic" },
      { ...base, grant_types: ["refresh_token"] },
      { ...base, response_types: ["token"] },
    ]) expect((await send(bad)).status).toBe(400);
  });
});
