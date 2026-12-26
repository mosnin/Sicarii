import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CLIENT_ID, CLIENT_SECRET, FakeDb, ISSUER, ORG } from "./admetos-fakes";

/**
 * getAuthContext is the one place that decides who the current user is. With
 * Admetos configured it must answer from the Admetos session alone: a Clerk
 * session is never consulted, and a revoked or foreign session is signed out.
 */

import { workspaceMarker } from "@/lib/admetos/scope";
const viewHeaders = new Headers();
const db = new FakeDb();
const jar = new Map<string, string>();
const clerkAuth = vi.fn(async () => ({ userId: "user_clerk", orgId: null, orgRole: null }));

vi.mock("@/lib/prisma", () => ({ prisma: db.client() }));
vi.mock("next/headers", () => ({
  headers: async () => viewHeaders,
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
  }),
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: clerkAuth,
  currentUser: vi.fn(async () => null),
  clerkClient: vi.fn(),
}));

const { getAuthContext, getAuthContextOrNull } = await import("@/lib/auth-utils");
const { prismaAdmetosStore } = await import("@/lib/admetos/store");
const { deriveKey, signSessionToken, SESSION_COOKIE } = await import("@/lib/admetos/session");

const ENV = {
  ADMETOS_ISSUER: ISSUER,
  ADMETOS_CLIENT_ID: CLIENT_ID,
  ADMETOS_CLIENT_SECRET: CLIENT_SECRET,
};

async function signedIn(secret = CLIENT_SECRET) {
  const store = prismaAdmetosStore(db.client());
  const expiresAt = new Date(Date.now() + 3600_000);
  const result = await store.signIn({
    issuer: ISSUER,
    subject: `usr_${Math.random().toString(36).slice(2, 12)}`,
    email: `${Math.random().toString(36).slice(2, 8)}@example.com`,
    emailVerified: true,
    name: "Ada",
    sid: "sid_1",
    org: ORG,
    expiresAt,
  });
  const token = await signSessionToken(
    { userId: result.userId, sessionId: result.sessionId },
    await deriveKey(secret, "session"),
    expiresAt,
  );
  jar.set(SESSION_COOKIE, token);
  return { ...result, store };
}

describe("getAuthContext with Admetos on", () => {
  beforeEach(() => {
    for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
    jar.clear();
    viewHeaders.delete("x-scalar-view");
    clerkAuth.mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("resolves the person and the org's workspace from the session, never Clerk", async () => {
    const s = await signedIn();
    const ctx = await getAuthContext();
    expect(ctx.actor.id).toBe(s.userId);
    expect(ctx.account.id).toBe(s.workspaceId);
    expect(ctx.account.accountType).toBe("workspace");
    expect(ctx.workspaceRole).toBe("admin");
    expect(clerkAuth).not.toHaveBeenCalled();
  });

  it("matches the rendered workspace and the signed-in person before using a switched cookie", async () => {
    const s = await signedIn();
    viewHeaders.set("x-scalar-view", workspaceMarker(s.workspaceId, s.userId));
    expect((await getAuthContext()).actor.id).toBe(s.userId);
    for (const other of [workspaceMarker("other", s.userId), workspaceMarker(s.workspaceId, "other"), ""]) {
      viewHeaders.set("x-scalar-view", other);
      await expect(getAuthContextOrNull()).rejects.toMatchObject({ status: 403 });
    }
  });

  it("treats a Clerk session as signed out", async () => {
    expect(await getAuthContextOrNull()).toBeNull();
    expect(clerkAuth).not.toHaveBeenCalled();
  });

  it("signs out a revoked session", async () => {
    const s = await signedIn();
    await s.store.revokeSession(s.sessionId);
    expect(await getAuthContextOrNull()).toBeNull();
  });

  it("refuses a cookie signed with another key", async () => {
    await signedIn("some-other-secret");
    expect(await getAuthContextOrNull()).toBeNull();
  });

  it("signs out a member removed from the workspace", async () => {
    const s = await signedIn();
    db.t.members = db.t.members.filter((m) => m.userId !== s.userId);
    expect(await getAuthContextOrNull()).toBeNull();
  });
});

describe("getAuthContext with Admetos off", () => {
  beforeEach(() => {
    vi.stubEnv("ADMETOS_CLIENT_SECRET", "");
    jar.clear();
    viewHeaders.delete("x-scalar-view");
    clerkAuth.mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("fails closed even when a legacy session exists", async () => {
    vi.stubEnv("ADMETOS_ISSUER", ISSUER);
    vi.stubEnv("ADMETOS_CLIENT_ID", CLIENT_ID);
    vi.stubEnv("ADMETOS_CLIENT_SECRET", CLIENT_SECRET);
    await signedIn();
    vi.stubEnv("ADMETOS_CLIENT_SECRET", "");
    await expect(getAuthContext()).rejects.toMatchObject({ status: 401 });
    expect(clerkAuth).not.toHaveBeenCalled();
  });
});
