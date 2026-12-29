import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  ACCOUNT_ERASED,
  ACCOUNT_LINKED_ELSEWHERE,
  EMAIL_AMBIGUOUS,
  EMAIL_UNVERIFIED,
  mapOrgRole,
  prismaAdmetosStore,
  type AdmetosSignIn,
  type LocalEmailCheck,
} from "@/lib/admetos/store";
import {
  ADMETOS_BACKCHANNEL_PATH,
  ADMETOS_CALLBACK_PATH,
  admetosConfig,
  isAdmetosEnabled,
  safeRedirectPath,
  type AdmetosConfig,
} from "@/lib/admetos/config";
import { backchannelLogout, completeSignIn, startSignIn } from "@/lib/admetos/flow";
import { deriveKey, readSessionToken, signSessionToken } from "@/lib/admetos/session";
import {
  AdmetosError,
  discover,
  verifyAccessToken,
  verifyIdToken,
  verifyLogoutToken,
  type Discovery,
} from "@/lib/admetos/tokens";
import {
  AUDIENCE,
  CLIENT_ID,
  CLIENT_SECRET,
  DISCOVERY,
  FakeDb,
  FakeIssuer,
  ISSUER,
  ORG,
  accessClaims,
  idClaims,
  logoutClaims,
  newKey,
  sign,
} from "./admetos-fakes";

const SITE = "https://scalar.test";
const CONFIG: AdmetosConfig = {
  issuer: ISSUER,
  clientId: CLIENT_ID,
  clientSecret: CLIENT_SECRET,
  audience: AUDIENCE,
  redirectUri: `${SITE}${ADMETOS_CALLBACK_PATH}`,
  postLogoutRedirectUri: `${SITE}/`,
};
const NOW = new Date("2026-12-07T12:00:00Z");

async function reason(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof AdmetosError) return e.reason;
    throw e;
  }
  return "accepted";
}

// =============================================================================
// Configuration
// =============================================================================

describe("config", () => {
  const full = {
    ADMETOS_ISSUER: `${ISSUER}/`,
    ADMETOS_CLIENT_ID: CLIENT_ID,
    ADMETOS_CLIENT_SECRET: CLIENT_SECRET,
    NEXT_PUBLIC_APP_URL: `${SITE}/`,
  };

  it("is on only when issuer, client id and secret are all set", () => {
    expect(admetosConfig(full)).toEqual(CONFIG);
    for (const key of ["ADMETOS_ISSUER", "ADMETOS_CLIENT_ID", "ADMETOS_CLIENT_SECRET"]) {
      expect(isAdmetosEnabled({ ...full, [key]: "" })).toBe(false);
      expect(isAdmetosEnabled({ ...full, [key]: undefined })).toBe(false);
    }
    expect(isAdmetosEnabled({})).toBe(false);
  });

  it("asks for the app's own audience", () => {
    expect(admetosConfig(full)?.audience).toBe("urn:admetos:app:scalar");
  });

  it("keeps the post-sign-in redirect on this site", () => {
    expect(safeRedirectPath("/crm?x=1", SITE)).toBe("/crm?x=1");
    expect(safeRedirectPath(`${SITE}/oauth/authorize?client_id=a`, SITE)).toBe(
      "/oauth/authorize?client_id=a",
    );
    for (const hostile of [
      "https://evil.test/x",
      "//evil.test/x",
      "/\\evil.test/x",
      "javascript:alert(1)",
      "/api/auth/admetos/login",
      "/sign-in",
    ]) {
      expect(safeRedirectPath(hostile, SITE)).toBe("/dashboard");
    }
    expect(safeRedirectPath(null, SITE)).toBe("/dashboard");
  });
});

// =============================================================================
// Discovery and token verification
// =============================================================================

describe("discovery", () => {
  it("accepts a document that names the configured issuer", async () => {
    const issuer = await FakeIssuer.create();
    expect((await discover(ISSUER, issuer.fetch)).jwks_uri).toBe(DISCOVERY.jwks_uri);
  });

  it("refuses a document that names another issuer", async () => {
    const issuer = await FakeIssuer.create();
    issuer.discoveryIssuer = "https://evil.test";
    expect(await reason(discover(`${ISSUER}/mismatch-a`, issuer.fetch))).toBe("discovery_invalid");
  });

  it("refuses an unreachable issuer", async () => {
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await reason(discover(`${ISSUER}/down`, down))).toBe("discovery_failed");
  });
});

describe("token verification", () => {
  let issuer: FakeIssuer;
  beforeEach(async () => {
    issuer = await FakeIssuer.create();
  });
  const idOpts = () => ({ jwks: issuer.jwks(), issuer: ISSUER, clientId: CLIENT_ID, nonce: "n-1" });
  const accessOpts = () => ({ jwks: issuer.jwks(), issuer: ISSUER, audience: AUDIENCE });
  const logoutOpts = () => ({ jwks: issuer.jwks(), issuer: ISSUER, clientId: CLIENT_ID });

  it("accepts a valid ID token and lowercases the email", async () => {
    const token = await sign(issuer.published.key, issuer.kid, idClaims({ nonce: "n-1" }));
    expect(await verifyIdToken(token, idOpts())).toMatchObject({
      subject: "usr_alice0001",
      email: "alice@example.com",
      emailVerified: true,
      sid: "sid_1",
    });
  });

  it("refuses a wrong issuer, audience, signing key or algorithm", async () => {
    const other = await newKey();
    const rsa = await newKey("RS256");
    const cases = [
      sign(issuer.published.key, issuer.kid, idClaims({ nonce: "n-1", iss: "https://evil.test" })),
      sign(issuer.published.key, issuer.kid, idClaims({ nonce: "n-1", aud: "another-client" })),
      sign(other.key, issuer.kid, idClaims({ nonce: "n-1" })),
      sign(rsa.key, issuer.kid, idClaims({ nonce: "n-1" }), { alg: "RS256" }),
    ];
    for (const token of cases) {
      expect(await reason(verifyIdToken(await token, idOpts()))).toBe("invalid_token");
    }
  });

  it("refuses an ID token whose nonce does not match, or has none", async () => {
    const wrong = await sign(issuer.published.key, issuer.kid, idClaims({ nonce: "n-2" }));
    expect(await reason(verifyIdToken(wrong, idOpts()))).toBe("nonce_mismatch");
    const none = await sign(issuer.published.key, issuer.kid, idClaims());
    expect(await reason(verifyIdToken(none, idOpts()))).toBe("nonce_mismatch");
  });

  it("requires an email and treats a string email_verified as unverified", async () => {
    const noEmail = await sign(issuer.published.key, issuer.kid, idClaims({ nonce: "n-1", email: undefined }));
    expect(await reason(verifyIdToken(noEmail, idOpts()))).toBe("email_missing");
    const stringly = await sign(
      issuer.published.key,
      issuer.kid,
      idClaims({ nonce: "n-1", email_verified: "true" }),
    );
    expect((await verifyIdToken(stringly, idOpts())).emailVerified).toBe(false);
  });

  it("accepts this app's at+jwt access token with one org", async () => {
    const ok = await sign(issuer.published.key, issuer.kid, accessClaims(), { typ: "at+jwt" });
    expect(await verifyAccessToken(ok, accessOpts())).toMatchObject({ subject: "usr_alice0001", org: ORG });
  });

  it("refuses another app's access token, a missing typ, or a missing or malformed org", async () => {
    const otherApp = await sign(
      issuer.published.key,
      issuer.kid,
      accessClaims({ aud: "urn:admetos:app:stored" }),
      { typ: "at+jwt" },
    );
    expect(await reason(verifyAccessToken(otherApp, accessOpts()))).toBe("invalid_token");
    const noTyp = await sign(issuer.published.key, issuer.kid, accessClaims());
    expect(await reason(verifyAccessToken(noTyp, accessOpts()))).toBe("not_access_token");
    const idTyp = await sign(issuer.published.key, issuer.kid, accessClaims(), { typ: "JWT" });
    expect(await reason(verifyAccessToken(idTyp, accessOpts()))).toBe("not_access_token");
    const noOrg = await sign(issuer.published.key, issuer.kid, accessClaims({ org: undefined }), {
      typ: "at+jwt",
    });
    expect(await reason(verifyAccessToken(noOrg, accessOpts()))).toBe("org_missing");
    const twoOrgs = await sign(issuer.published.key, issuer.kid, accessClaims({ org: [ORG, ORG] }), {
      typ: "at+jwt",
    });
    expect(await reason(verifyAccessToken(twoOrgs, accessOpts()))).toBe("org_invalid");
    const badRole = await sign(
      issuer.published.key,
      issuer.kid,
      accessClaims({ org: { ...ORG, role: "superuser" } }),
      { typ: "at+jwt" },
    );
    expect(await reason(verifyAccessToken(badRole, accessOpts()))).toBe("org_invalid");
  });

  it("verifies logout tokens: events, no nonce, a target, a jti, freshness", async () => {
    const lk = (claims: Parameters<typeof logoutClaims>[0], iat?: number) =>
      sign(issuer.published.key, issuer.kid, logoutClaims(claims), { typ: "logout+jwt", iat });
    expect(await verifyLogoutToken(await lk({}), logoutOpts())).toMatchObject({
      sid: "sid_1",
      sub: "usr_alice0001",
    });
    expect(await reason(verifyLogoutToken(await lk({ nonce: "n" }), logoutOpts()))).toBe("logout_token_nonce");
    expect(await reason(verifyLogoutToken(await lk({ events: {} }), logoutOpts()))).toBe("logout_event_missing");
    expect(await reason(verifyLogoutToken(await lk({ jti: undefined }), logoutOpts()))).toBe(
      "logout_token_incomplete",
    );
    expect(await reason(verifyLogoutToken(await lk({ sid: undefined, sub: undefined }), logoutOpts()))).toBe(
      "logout_target_missing",
    );
    expect(await reason(verifyLogoutToken(await lk({ aud: "other" }), logoutOpts()))).toBe("invalid_token");
    expect(await reason(verifyLogoutToken(await lk({ iss: "https://evil.test" }), logoutOpts()))).toBe(
      "invalid_token",
    );
    const stale = Math.floor(Date.now() / 1000) - 10 * 60;
    expect(await reason(verifyLogoutToken(await lk({}, stale), logoutOpts()))).toBe("invalid_token");
    const asAccess = await sign(issuer.published.key, issuer.kid, logoutClaims(), { typ: "at+jwt" });
    expect(await reason(verifyLogoutToken(asAccess, logoutOpts()))).toBe("not_logout_token");
  });
});

// =============================================================================
// The whole flow: start -> fake issuer -> complete -> store
// =============================================================================

interface Harness {
  issuer: FakeIssuer;
  db: FakeDb;
  key: Uint8Array;
  emailVerifiedLocally: LocalEmailCheck;
}

async function harness(over: Partial<Harness> = {}): Promise<Harness> {
  return {
    issuer: over.issuer ?? (await FakeIssuer.create()),
    db: over.db ?? new FakeDb(),
    key: over.key ?? (await deriveKey(CLIENT_SECRET, "flow")),
    emailVerifiedLocally: over.emailVerifiedLocally ?? (async () => false),
  };
}

async function signInOnce(
  h: Harness,
  opts: {
    query?: (state: string, code: string) => Record<string, string>;
    flowToken?: (real: string) => string | undefined;
    targetOrg?:string;
  } = {},
) {
  const { url, flowToken } = await startSignIn({
    config: CONFIG,
    discovery: DISCOVERY as Discovery,
    key: h.key,
    redirectTo: "/crm",
    targetOrg:opts.targetOrg,
  });
  const authorize = new URL(url);
  const code = h.issuer.issueCode(authorize.searchParams);
  const state = authorize.searchParams.get("state")!;
  const store = prismaAdmetosStore(h.db.client(), {
    clock: () => NOW,
    emailVerifiedLocally: h.emailVerifiedLocally,
  });
  const result = await completeSignIn({
    config: CONFIG,
    discovery: DISCOVERY as Discovery,
    jwks: h.issuer.jwks(),
    store,
    key: h.key,
    query: new URLSearchParams(opts.query ? opts.query(state, code) : { code, state }),
    flowToken: opts.flowToken ? opts.flowToken(flowToken) : flowToken,
    fetchImpl: h.issuer.fetch,
    now: () => NOW,
  });
  return { result, authorize, store };
}

describe("startSignIn", () => {
  it("sends code + PKCE S256 + state + nonce + the app's resource", async () => {
    const h = await harness();
    const { authorize } = await signInOnce(h);
    const p = authorize.searchParams;
    expect(`${authorize.origin}${authorize.pathname}`).toBe(DISCOVERY.authorization_endpoint);
    expect(p.get("response_type")).toBe("code");
    expect(p.get("client_id")).toBe(CLIENT_ID);
    expect(p.get("redirect_uri")).toBe(CONFIG.redirectUri);
    expect(p.get("code_challenge_method")).toBe("S256");
    expect(p.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(p.get("state")).toBeTruthy();
    expect(p.get("nonce")).toBeTruthy();
    expect(p.get("resource")).toBe(AUDIENCE);
    expect(p.get("scope")).toBe("openid profile email org:read");
  });
});

describe("completeSignIn", () => {
  it("creates the user, the org's workspace, the membership and a session", async () => {
    const h = await harness();
    const { result } = await signInOnce(h);
    expect(result).toMatchObject({ ok: true, redirectTo: "/crm" });
    if (!result.ok) return;

    const user = h.db.t.users.find((u) => u.id === result.userId)!;
    expect(user).toMatchObject({
      accountType: "user",
      email: "alice@example.com",
      firstName: "Alice",
      lastName: "Liddell",
      plan: "free",
      creditsRemaining: 200,
    });
    expect(String(user.clerkId)).toMatch(/^admetos:/);
    const workspace = h.db.t.users.find((u) => u.id === result.workspaceId)!;
    expect(workspace).toMatchObject({ accountType: "workspace", workspaceName: "Acme" });
    expect(h.db.t.workspaces).toMatchObject([{ issuer: ISSUER, orgId: ORG.id, workspaceId: workspace.id }]);
    expect(h.db.t.members).toMatchObject([{ workspaceId: workspace.id, userId: user.id, role: "admin" }]);
    expect(h.db.t.sessions).toMatchObject([
      { id: result.sessionId, sid: "sid_1", userId: user.id, workspaceId: workspace.id, revokedAt: null },
    ]);
  });

  it("refuses a state that does not match the flow cookie", async () => {
    const h = await harness();
    const { result } = await signInOnce(h, { query: (_s, code) => ({ code, state: "forged" }) });
    expect(result).toEqual({ ok: false, reason: "state_mismatch" });
  });

  it("refuses a missing or tampered flow cookie", async () => {
    const h = await harness();
    expect((await signInOnce(h, { flowToken: () => undefined })).result).toEqual({
      ok: false,
      reason: "flow_missing",
    });
    // A flow cookie signed with any other key is not ours.
    const { flowToken } = await startSignIn({
      config: CONFIG,
      discovery: DISCOVERY as Discovery,
      key: await deriveKey("another-secret", "flow"),
      redirectTo: "/",
    });
    expect((await signInOnce(h, { flowToken: () => flowToken })).result).toEqual({
      ok: false,
      reason: "flow_invalid",
    });
  });

  it("refuses an error answer from the issuer, and a code it did not issue", async () => {
    const h = await harness();
    expect(
      (await signInOnce(h, { query: (state) => ({ state, error: "access_denied" }) })).result,
    ).toEqual({ ok: false, reason: "provider_error" });
    expect((await signInOnce(h, { query: (state) => ({ state, code: "not-issued" }) })).result).toEqual({
      ok: false,
      reason: "token_exchange_failed",
    });
  });

  it("sends a workspace hint but only accepts an issuer token for that exact organization",async()=>{
    const h=await harness();
    const {authorize,result}=await signInOnce(h,{targetOrg:"org_unavailable1"});
    expect(authorize.searchParams.get("org_hint")).toBe("org_unavailable1");
    expect(authorize.searchParams.get("prompt")).toBe("select_account");
    expect(result).toEqual({ok:false,reason:"workspace_mismatch"});
    expect(h.db.t.sessions).toHaveLength(0);
  });

  it("refuses ID and access tokens that name different subjects", async () => {
    const h = await harness();
    h.issuer.accessOverrides = { sub: "usr_mallory01" };
    expect((await signInOnce(h)).result).toEqual({ ok: false, reason: "subject_mismatch" });
    expect(h.db.t.users).toHaveLength(0);
  });

  it("refuses a token response without an access token, or one with no org", async () => {
    const h = await harness();
    h.issuer.omitAccessToken = true;
    expect((await signInOnce(h)).result).toEqual({ ok: false, reason: "no_access_token" });
    h.issuer.omitAccessToken = false;
    h.issuer.accessOverrides = { org: undefined };
    expect((await signInOnce(h)).result).toEqual({ ok: false, reason: "org_missing" });
  });

  it("refuses an access token that is not at+jwt or is for another app", async () => {
    const h = await harness();
    h.issuer.accessTyp = undefined;
    expect((await signInOnce(h)).result).toEqual({ ok: false, reason: "not_access_token" });
    h.issuer.accessTyp = "at+jwt";
    h.issuer.accessOverrides = { aud: "urn:admetos:app:govern" };
    expect((await signInOnce(h)).result).toEqual({ ok: false, reason: "invalid_token" });
  });

  it("refuses an ID token for another client", async () => {
    const h = await harness();
    h.issuer.idOverrides = { aud: "someone-else" };
    expect((await signInOnce(h)).result).toEqual({ ok: false, reason: "invalid_token" });
  });

  it("refuses a first sign-in whose email is not verified", async () => {
    const h = await harness();
    h.issuer.idOverrides = { email_verified: false };
    expect((await signInOnce(h)).result).toEqual({ ok: false, reason: EMAIL_UNVERIFIED });
    expect(h.db.t.users).toHaveLength(0);
  });
});

// =============================================================================
// Accounts and workspaces
// =============================================================================

describe("linking an existing Scalar account", () => {
  it("links by verified email on the first sign-in and keeps proven credentials", async () => {
    const h = await harness({ emailVerifiedLocally: async () => true });
    const existing = h.db.addUser({ email: "alice@example.com" });
    h.db.t.apiKeys.push({ id: "k1", userId: existing.id, revokedAt: null });
    const { result } = await signInOnce(h);
    expect(result).toMatchObject({ ok: true, userId: existing.id });
    expect(h.db.t.users.filter((u) => u.accountType === "user")).toHaveLength(1);
    expect(h.db.t.apiKeys[0].revokedAt).toBeNull();
  });

  it("revokes API keys and OAuth grants when the old account never proved the mailbox", async () => {
    const check = vi.fn<LocalEmailCheck>(async () => false);
    const h = await harness({ emailVerifiedLocally: check });
    const existing = h.db.addUser({ email: "ALICE@example.com" });
    const bystander = h.db.addUser({ email: "bob@example.com" });
    h.db.t.apiKeys.push(
      { id: "k1", userId: existing.id, revokedAt: null },
      { id: "k2", userId: bystander.id, revokedAt: null },
    );
    h.db.t.grants.push({ id: "g1", userId: existing.id, revokedAt: null });
    const { result } = await signInOnce(h);
    expect(result).toMatchObject({ ok: true, userId: existing.id });
    expect(check).toHaveBeenCalledWith(expect.objectContaining({ id: existing.id }));
    expect(h.db.t.apiKeys.find((k) => k.id === "k1")!.revokedAt).toEqual(NOW);
    expect(h.db.t.apiKeys.find((k) => k.id === "k2")!.revokedAt).toBeNull();
    expect(h.db.t.grants[0]).toMatchObject({ revokedAt: NOW, revokedReason: "admetos_link" });
  });

  it("treats a failing local check as unproven", async () => {
    const h = await harness({
      emailVerifiedLocally: async () => {
        throw new Error("clerk down");
      },
    });
    const existing = h.db.addUser({ email: "alice@example.com" });
    h.db.t.apiKeys.push({ id: "k1", userId: existing.id, revokedAt: null });
    expect((await signInOnce(h)).result).toMatchObject({ ok: true, userId: existing.id });
    expect(h.db.t.apiKeys[0].revokedAt).toEqual(NOW);
  });

  it("refuses an account already linked to a different Admetos subject", async () => {
    const h = await harness();
    const existing = h.db.addUser({ email: "alice@example.com" });
    h.db.t.identities.push({ issuer: ISSUER, subject: "usr_someone01", userId: existing.id, email: "x" });
    expect((await signInOnce(h)).result).toEqual({ ok: false, reason: ACCOUNT_LINKED_ELSEWHERE });
    expect(h.db.t.sessions).toHaveLength(0);
  });

  it("refuses when two Scalar accounts share the email", async () => {
    const h = await harness();
    h.db.addUser({ email: "alice@example.com" });
    h.db.addUser({ email: "Alice@example.com" });
    expect((await signInOnce(h)).result).toEqual({ ok: false, reason: EMAIL_AMBIGUOUS });
  });

  it("never links to a workspace row that happens to carry the email", async () => {
    const h = await harness();
    const ws = h.db.addUser({ email: "alice@example.com", accountType: "workspace" });
    const { result } = await signInOnce(h);
    expect(result.ok && result.userId).not.toBe(ws.id);
  });

  it("resolves later sign-ins by subject, not email", async () => {
    const h = await harness();
    const first = await signInOnce(h);
    h.issuer.idOverrides = { email: "alice@new-domain.example", email_verified: false };
    h.db.addUser({ email: "alice@new-domain.example" });
    const second = await signInOnce(h);
    expect(first.result.ok && second.result.ok).toBe(true);
    if (!first.result.ok || !second.result.ok) return;
    expect(second.result.userId).toBe(first.result.userId);
    expect(h.db.t.identities).toHaveLength(1);
    expect(h.db.t.identities[0].email).toBe("alice@new-domain.example");
  });
});

describe("after a lifecycle event", () => {
  it("refuses an erased subject, never filling its anonymised row in again", async () => {
    const h = await harness();
    const first = await signInOnce(h);
    if (!first.result.ok) throw new Error("sign-in failed");
    // What person.erased leaves (src/lib/admetos/members.ts).
    const identity = h.db.t.identities[0];
    Object.assign(identity, { email: "", erasedAt: NOW });
    const user = h.db.t.users.find((u) => u.id === identity.userId)!;
    Object.assign(user, { firstName: "Former member", lastName: null, email: "" });
    const sessions = h.db.t.sessions.length;

    expect((await signInOnce(h)).result).toEqual({ ok: false, reason: ACCOUNT_ERASED });
    expect(identity.email).toBe("");
    expect(user).toMatchObject({ firstName: "Former member", email: "" });
    expect(h.db.t.sessions).toHaveLength(sessions);
  });

  it("a sign-in naming an org Scalar was uninstalled from opens it again", async () => {
    const h = await harness();
    const first = await signInOnce(h);
    if (!first.result.ok) throw new Error("sign-in failed");
    h.db.t.workspaces[0].endedAt = NOW;
    expect((await signInOnce(h)).result.ok).toBe(true);
    expect(h.db.t.workspaces[0].endedAt).toBeNull();
  });
});

describe("organizations as workspaces", () => {
  it("reuses the org's workspace, follows its name, and sets the role from the token", async () => {
    const h = await harness();
    const first = await signInOnce(h);
    h.issuer.accessOverrides = { org: { ...ORG, name: "Acme Corp", slug: "acme-corp", role: "member" } };
    const second = await signInOnce(h);
    if (!first.result.ok || !second.result.ok) throw new Error("sign-in failed");
    expect(second.result.workspaceId).toBe(first.result.workspaceId);
    expect(h.db.t.workspaces).toHaveLength(1);
    const workspaceId = first.result.workspaceId;
    expect(h.db.t.users.find((u) => u.id === workspaceId)!.workspaceName).toBe("Acme Corp");
    expect(h.db.t.members).toEqual([expect.objectContaining({ role: "member" })]);
  });

  it("gives a different org a different workspace", async () => {
    const h = await harness();
    const a = await signInOnce(h);
    h.issuer.accessOverrides = { org: { id: "org_globex1234", slug: "globex", name: "Globex", role: "admin" } };
    const b = await signInOnce(h);
    if (!a.result.ok || !b.result.ok) throw new Error("sign-in failed");
    expect(b.result.workspaceId).not.toBe(a.result.workspaceId);
    expect(b.result.userId).toBe(a.result.userId);
  });

  it("maps roles without widening them", () => {
    expect(mapOrgRole("owner")).toBe("admin");
    expect(mapOrgRole("admin")).toBe("admin");
    expect(mapOrgRole("member")).toBe("member");
  });

  it("does not link the same user to a second subject even across a race", async () => {
    const db = new FakeDb();
    const store = prismaAdmetosStore(db.client(), { clock: () => NOW });
    const base: AdmetosSignIn = {
      issuer: ISSUER,
      subject: "usr_alice0001",
      email: "alice@example.com",
      emailVerified: true,
      name: null,
      sid: null,
      org: ORG,
      expiresAt: new Date(NOW.getTime() + 3600_000),
    };
    const a = await store.signIn(base);
    expect(await reason(store.signIn({ ...base, subject: "usr_imposter1" }))).toBe(ACCOUNT_LINKED_ELSEWHERE);
    expect(db.t.identities).toEqual([expect.objectContaining({ userId: a.userId, subject: "usr_alice0001" })]);
  });
});

// =============================================================================
// Sessions and back-channel logout
// =============================================================================

describe("sessions", () => {
  it("round-trips the cookie and refuses another key", async () => {
    const key = await deriveKey(CLIENT_SECRET, "session");
    const token = await signSessionToken({ userId: "u1", sessionId: "s1" }, key, new Date(Date.now() + 60_000));
    expect(await readSessionToken(token, key)).toEqual({ userId: "u1", sessionId: "s1" });
    expect(await readSessionToken(token, await deriveKey("rotated-secret", "session"))).toBeNull();
    // The flow key is a different key: a flow cookie is never a session.
    expect(await readSessionToken(token, await deriveKey(CLIENT_SECRET, "flow"))).toBeNull();
    expect(await readSessionToken(undefined, key)).toBeNull();
  });

  it("refuses an expired cookie", async () => {
    const key = await deriveKey(CLIENT_SECRET, "session");
    const token = await signSessionToken({ userId: "u1", sessionId: "s1" }, key, new Date(Date.now() - 1000));
    expect(await readSessionToken(token, key)).toBeNull();
  });

  it("is active until revoked or expired, and only for its own user", async () => {
    const h = await harness();
    const { result, store } = await signInOnce(h);
    if (!result.ok) throw new Error("sign-in failed");
    expect(await store.activeSession(result.sessionId, result.userId)).toEqual({
      userId: result.userId,
      workspaceId: result.workspaceId,
    });
    expect(await store.activeSession(result.sessionId, "someone-else")).toBeNull();
    await store.revokeSession(result.sessionId);
    expect(await store.activeSession(result.sessionId, result.userId)).toBeNull();

    const later = prismaAdmetosStore(h.db.client(), { clock: () => new Date(NOW.getTime() + 8 * 86400_000) });
    const again = await signInOnce(h);
    if (!again.result.ok) throw new Error("sign-in failed");
    expect(await later.activeSession(again.result.sessionId, again.result.userId)).toBeNull();
  });
});

describe("back-channel logout", () => {
  async function setup() {
    const h = await harness();
    const one = await signInOnce(h);
    h.issuer.idOverrides = { sid: "sid_2" };
    const two = await signInOnce(h);
    if (!one.result.ok || !two.result.ok) throw new Error("sign-in failed");
    // Real time: logout tokens are minted now, and their replay records are
    // pruned against the store's clock.
    const store = prismaAdmetosStore(h.db.client());
    const logout = async (claims: Parameters<typeof logoutClaims>[0] = {}) =>
      backchannelLogout({
        config: CONFIG,
        jwks: h.issuer.jwks(),
        store,
        logoutToken: await sign(h.issuer.published.key, h.issuer.kid, logoutClaims(claims), {
          typ: "logout+jwt",
        }),
      });
    const revoked = () => h.db.t.sessions.filter((s) => s.revokedAt).map((s) => s.sid);
    return { h, store, logout, revoked };
  }

  it("ends the session named by sid", async () => {
    const { logout, revoked } = await setup();
    expect(await logout({ sub: undefined, sid: "sid_1" })).toEqual({ status: 200, revoked: 1 });
    expect(revoked()).toEqual(["sid_1"]);
  });

  it("ends every session of the sub", async () => {
    const { logout, revoked } = await setup();
    expect(await logout({ sid: undefined })).toEqual({ status: 200, revoked: 2 });
    expect(revoked().sort()).toEqual(["sid_1", "sid_2"]);
  });

  it("answers 200 for a sub it does not know, and revokes nothing", async () => {
    const { logout, revoked } = await setup();
    expect(await logout({ sid: undefined, sub: "usr_stranger1" })).toEqual({ status: 200, revoked: 0 });
    expect(revoked()).toEqual([]);
  });

  it("refuses a replayed logout token and leaves newer sessions alone", async () => {
    const { h, store, revoked } = await setup();
    const token = await sign(h.issuer.published.key, h.issuer.kid, logoutClaims({ sid: undefined }), {
      typ: "logout+jwt",
    });
    const deliver = () => backchannelLogout({ config: CONFIG, jwks: h.issuer.jwks(), store, logoutToken: token });
    expect(await deliver()).toEqual({ status: 200, revoked: 2 });
    const fresh = await signInOnce(h);
    if (!fresh.result.ok) throw new Error("sign-in failed");
    expect(await deliver()).toEqual({ status: 400, revoked: 0, reason: "logout_token_replayed" });
    const freshId = fresh.result.sessionId;
    expect(h.db.t.sessions.find((s) => s.id === freshId)?.revokedAt).toBeNull();
    expect(revoked()).toHaveLength(2);
  });

  it("refuses a missing, unsigned or foreign token", async () => {
    const { h, store } = await setup();
    expect(await backchannelLogout({ config: CONFIG, jwks: h.issuer.jwks(), store, logoutToken: null })).toEqual({
      status: 400,
      revoked: 0,
      reason: "missing",
    });
    const other = await newKey();
    const foreign = await sign(other.key, h.issuer.kid, logoutClaims(), { typ: "logout+jwt" });
    expect(
      await backchannelLogout({ config: CONFIG, jwks: h.issuer.jwks(), store, logoutToken: foreign }),
    ).toMatchObject({ status: 400, reason: "invalid_token" });
  });
});

// =============================================================================
// The manifest
// =============================================================================

describe("public/.well-known/admetos-app.json", () => {
  const manifest = JSON.parse(
    readFileSync(path.resolve(__dirname, "../public/.well-known/admetos-app.json"), "utf8"),
  );

  it("declares this app, https only, with the routes this code serves", () => {
    expect(manifest.manifestVersion).toBe(1);
    expect(manifest.id).toBe("scalar");
    const urls: string[] = [
      manifest.homepage,
      manifest.publisher.url,
      ...manifest.auth.redirectUris,
      ...manifest.auth.postLogoutRedirectUris,
      manifest.auth.backchannelLogoutUri,
      manifest.mcp.url,
    ];
    for (const u of urls) expect(new URL(u).protocol).toBe("https:");
    expect(manifest.auth.redirectUris.map((u: string) => new URL(u).pathname)).toEqual([ADMETOS_CALLBACK_PATH]);
    expect(new URL(manifest.auth.backchannelLogoutUri).pathname).toBe(ADMETOS_BACKCHANNEL_PATH);
    expect(manifest.auth.scopes).toEqual(expect.arrayContaining(["openid", "profile", "email", "org:read"]));
    expect(new URL(manifest.mcp.url).pathname).toBe("/api/mcp/mcp");
  });
});
