import { grantAuthority } from "@/lib/oauth-client/authority";
import { Client } from "pg";
import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { listConnections, disconnect } from "@/lib/oauth-client/connections";
import { prisma } from "@/lib/prisma";
import {
  authorizationClient,
  ChangedClient,
  reviewedDocument,
  mcpResource,
} from "@/lib/oauth-client/registration";
import {
  hashSecret,
  issueAuthorizationCode,
  exchangeAuthorizationCode,
  rotateRefreshToken,
  authenticateOauthAccessToken,
  verifyConsentTicket,
  signConsentTicket,
  revokeGrant,
  type ConsentTicket,
} from "@/lib/oauth-server";

const provider = vi.hoisted(() => vi.fn());
vi.mock("@/lib/oauth-client/transport", async (original) => ({
  ...(await original<typeof import("@/lib/oauth-client/transport")>()),
  fetchDocument: provider,
}));
const verifier = "x".repeat(64);
const codeChallenge = createHash("sha256").update(verifier).digest("base64url");
const person = async () =>
  (await prisma.user.create({ data: { clerkId: randomUUID(), email: randomUUID() + "@fixture.test" } })).id;
const issuer = "https://accounts.fixture.test";

describe.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1")(
  "consented connector authority in PostgreSQL",
  () => {
    let accountId: string, userId: string, clientId: string, redirectUri: string;
    const publish = (extra: Record<string, unknown> = {}) =>
      provider.mockImplementation(async () =>
        Response.json(
          {
            client_name: "Lab editor",
            client_id: clientId,
            redirect_uris: [redirectUri],
            grant_types: ["authorization_code", "refresh_token"],
            ...extra,
          },
          { headers: { "cache-control": "no-store" } },
        ),
      );
    async function review() {
      const named = await authorizationClient(clientId, userId);
      if (!named) throw new Error("Could not review the public client");
      const ticket = verifyConsentTicket(
        signConsentTicket({
          clientRowId: named.rowId,
          documentId: clientId,
          codeChallenge,
          decisionId: randomUUID(),
          userId,
          contextId: accountId,
          redirectUri,
          scopes: named.scopes,
          resource: mcpResource(),
        }),
      );
      if (!ticket) throw new Error("Missing ticket");
      return ticket;
    }
    async function approve(ticket: ConsentTicket) {
      const document = await reviewedDocument(ticket);
      return issueAuthorizationCode({ ...ticket, document, accountId });
    }
    function exchange(code: string, codeVerifier = verifier) {
      return exchangeAuthorizationCode({
        clientId,
        code,
        redirectUri,
        codeVerifier,
        resource: mcpResource(),
      });
    }
    beforeEach(async () => {
      vi.stubEnv("ADMETOS_ISSUER", issuer);
      vi.stubEnv("OAUTH_CONSENT_SECRET", randomUUID());
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://sales.fixture.test");
      accountId = await person();
      userId = await person();
      await prisma.admetosWorkspace.create({
        data: { workspaceId: accountId, issuer, orgId: "org_" + randomUUID() },
      });
      await prisma.teamMember.create({ data: { workspaceId: accountId, userId, role: "member" } });
      clientId = "https://editor.fixture.test/" + randomUUID() + ".json";
      redirectUri = "https://editor.fixture.test/callback";
      provider.mockReset();
      publish();
    });
    afterEach(async () => {
      await prisma.oauthClient.deleteMany({ where: { clientId } });
      await prisma.user.deleteMany({ where: { id: { in: [accountId, userId] } } });
      vi.unstubAllEnvs();
    });
    it("keeps preview transient, rechecks the exact document and membership on approval", async () => {
      const ticket = await review();
      expect(await prisma.oauthClient.count({ where: { clientId } })).toBe(0);
      publish({ client_name: "New editor" });
      await expect(approve(ticket)).rejects.toThrow(ChangedClient);
      publish();
      await expect(approve({ ...ticket, scopes: ["crm:read"] })).rejects.toThrow(ChangedClient);
      await expect(approve({ ...ticket, resource: "https://other.fixture.test/mcp" })).rejects.toThrow(
        ChangedClient,
      );
      await prisma.teamMember.deleteMany({ where: { workspaceId: accountId, userId } });
      await expect(approve(ticket)).rejects.toThrow(ChangedClient);
      expect(await prisma.oauthClient.count({ where: { clientId } })).toBe(0);
    });
    it("binds one approval to one grant, checks PKCE before discovery and stops access if the person leaves", async () => {
      const ticket = await review();
      const attempts = await Promise.allSettled([approve(ticket), approve(ticket)]);
      const ok = attempts.filter((r) => r.status === "fulfilled");
      expect(ok.length).toBe(1);
      const code = ok[0].value;
      expect(await prisma.oauthGrant.count({ where: { userId, accountId } })).toBe(1);
      provider.mockClear();
      expect((await exchange(code, "y".repeat(64))).ok).toBe(false);
      expect(provider).not.toHaveBeenCalled();
      const result = await exchange(code);
      if (!result.ok) throw new Error(result.error);
      expect(await authenticateOauthAccessToken(result.tokens.access_token)).toMatchObject({
        userId,
        accountId,
        workspaceRole: "member",
        clientId,
        resource: mcpResource(),
        scopes: ["mcp"],
      });
      await prisma.teamMember.deleteMany({ where: { workspaceId: accountId, userId } });
      expect(await authenticateOauthAccessToken(result.tokens.access_token)).toBeNull();
      expect(await prisma.oauthToken.count({ where: { grantId: ticket.decisionId, revokedAt: null } })).toBe(
        0,
      );
    });
    function duringDiscovery(action: () => Promise<unknown>) {
      const metadata = provider.getMockImplementation()!;
      provider.mockImplementationOnce(async () => {
        await action();
        return metadata();
      });
    }

    async function pair() {
      const ticket = await review();
      const result = await exchange(await approve(ticket));
      if (!result.ok || !result.tokens.refresh_token) throw new Error("Missing initial pair");
      const refreshToken = result.tokens.refresh_token;
      return {
        grantId: ticket.decisionId!,
        accessHash: hashSecret(result.tokens.access_token),
        access: () => authenticateOauthAccessToken(result.tokens.access_token),
        rotate: () => rotateRefreshToken({ clientId, refreshToken, resource: mcpResource() }),
      };
    }

    it("pauses direct connections on uninstall or issuer mismatch without losing local records", async () => {
      const session = await pair();
      const pending = await approve(await review());
      const approval = await review();
      const where = { workspaceId: accountId };
      await prisma.admetosWorkspace.update({ where, data: { endedAt: new Date() } });
      expect(await session.access()).toBeNull();
      expect(await session.rotate()).toMatchObject({ ok: false, error: "invalid_grant" });
      expect(await exchange(pending)).toMatchObject({ ok: false, error: "invalid_grant" });
      await expect(approve(approval)).rejects.toThrow(ChangedClient);
      expect(await prisma.teamMember.count({ where })).toBe(1);
      expect(await prisma.oauthGrant.count({ where: { accountId, revokedAt: null } })).toBe(2);
      await prisma.admetosWorkspace.update({ where, data: { endedAt: null } });
      vi.stubEnv("ADMETOS_ISSUER", "https://other.fixture.test");
      expect(await session.access()).toBeNull();
      expect((await session.rotate()).ok).toBe(false);
      vi.stubEnv("ADMETOS_ISSUER", issuer + "/");
      expect(await session.access()).toMatchObject({ accountId, userId });
      expect((await session.rotate()).ok).toBe(true);
    });

    it("honors erasure on both personal and workspace connections", async () => {
      const workspace = await pair();
      const approval = await review();
      const document = await reviewedDocument(approval);
      const personal = await exchange(
        await issueAuthorizationCode({ ...approval, document, accountId: userId }),
      );
      if (!personal.ok) throw new Error(personal.error);
      const personalRead = () => authenticateOauthAccessToken(personal.tokens.access_token);
      expect(await personalRead()).toMatchObject({ accountId: userId, workspaceRole: null });
      const pending = await review();
      await prisma.admetosIdentity.create({
        data: {
          issuer,
          userId,
          subject: randomUUID(),
          email: "erased@fixture.test",
          lastSignInAt: new Date(),
          erasedAt: new Date(),
        },
      });
      expect(await personalRead()).toBeNull();
      expect(await workspace.access()).toBeNull();
      await expect(approve(pending)).rejects.toThrow(ChangedClient);
      await expect(issueAuthorizationCode({ ...pending, document, accountId: userId })).rejects.toThrow(
        ChangedClient,
      );
      expect(await prisma.oauthGrant.count({ where: { userId, revokedAt: null } })).toBe(0);
      expect(await prisma.oauthToken.count({ where: { grant: { userId }, revokedAt: null } })).toBe(0);
    });

    it("does not issue a new pair when the owner changes state during document discovery", async () => {
      const session = await pair();
      const grantId = session.grantId;
      duringDiscovery(() => revokeGrant(grantId, "user"));
      expect(await session.rotate()).toMatchObject({ ok: false, error: "invalid_grant" });
      expect(await prisma.oauthToken.count({ where: { grantId, revokedAt: null } })).toBe(0);
      expect(await prisma.oauthToken.count({ where: { grantId } })).toBe(2);
      const pending = await approve(await review());
      duringDiscovery(() =>
        prisma.admetosWorkspace.update({ where: { workspaceId: accountId }, data: { endedAt: new Date() } }),
      );
      expect(await exchange(pending)).toMatchObject({ ok: false, error: "invalid_grant" });
      expect(await prisma.oauthGrant.count({ where: { accountId, revokedAt: null } })).toBe(1);
      expect(await prisma.oauthToken.count({ where: { grant: { accountId } } })).toBe(2);
    });

    it("checks the operator decision again when token discovery and disabling overlap", async () => {
      const session = await pair();
      duringDiscovery(() =>
        prisma.oauthClient.update({ where: { clientId }, data: { disabledAt: new Date() } }),
      );
      expect(await session.rotate()).toMatchObject({ ok: false, error: "invalid_client" });
      expect(await prisma.oauthToken.count({ where: { grantId: session.grantId, rotatedAt: null } })).toBe(2);
      expect(await session.access()).toBeNull();
    });

    it("keeps failed transactions retryable for both codes and renewals", async () => {
      const ticket = await review();
      const grantId = ticket.decisionId!;
      const code = await approve(ticket);
      async function failAtCommit(run: () => Promise<unknown>) {
        const transaction = prisma.$transaction.bind(prisma);
        const interceptor = vi.spyOn(prisma, "$transaction").mockImplementationOnce(async (op: unknown) =>
          transaction(async (tx) => {
            if (typeof op !== "function") throw new Error("Expected transaction callback");
            const result = await op(tx);
            expect(result.ok).toBe(true);
            throw new Error("Simulated lost commit");
          }),
        );
        try {
          await expect(run()).rejects.toThrow("Simulated lost commit");
        } finally {
          interceptor.mockRestore();
        }
      }
      await failAtCommit(() => exchange(code));
      expect(await prisma.oauthAuthCode.count({ where: { grantId, consumedAt: null } })).toBe(1);
      expect(await prisma.oauthToken.count({ where: { grantId } })).toBe(0);
      const initial = await exchange(code);
      if (!initial.ok) throw new Error(initial.error);
      const rotate = () =>
        rotateRefreshToken({ clientId, refreshToken: initial.tokens.refresh_token, resource: mcpResource() });
      await failAtCommit(rotate);
      expect(await prisma.oauthToken.count({ where: { grantId, rotatedAt: null } })).toBe(2);
      expect((await rotate()).ok).toBe(true);
      expect(await prisma.oauthToken.count({ where: { grantId } })).toBe(4);
    });

    it("serializes concurrent renewals and withdraws every successor on a replay", async () => {
      const session = await pair();
      const outcomes = await Promise.all([session.rotate(), session.rotate()]);
      expect(outcomes.filter((r) => r.ok)).toHaveLength(1);
      expect(outcomes.find((r) => !r.ok)).toMatchObject({ revoked: "refresh_token_replay_revoked" });
      expect(await session.access()).toBeNull();
      expect(await prisma.oauthToken.count({ where: { grantId: session.grantId, revokedAt: null } })).toBe(0);
    });

    it("coalesces a burst of requests into one last-used stamp", async () => {
      const session = await pair();
      const where = { grantId: session.grantId, kind: "access" };
      expect(await session.access()).toMatchObject({ userId });
      const first = await prisma.oauthToken.findFirstOrThrow({ where });
      expect(first.lastUsedAt).toBeInstanceOf(Date);
      const reads = await Promise.all(Array.from({ length: 10 }, session.access));
      expect(reads.every((r) => r?.accountId === accountId)).toBe(true);
      expect((await prisma.oauthToken.findFirstOrThrow({ where })).lastUsedAt).toEqual(first.lastUsedAt);
    });

    if (process.env.SCALAR_MEASURE_CONNECTORS === "1") {
      it("measures direct workspace authorization under concurrent read load", async () => {
        const session = await pair();
        // Compare the old nested adapter reads to the production snapshot
        // with the same connection pool, role changes and active grant.
        const nested = async () => {
          const row = await prisma.oauthToken.findUnique({
            where: { tokenHash: session.accessHash },
            include: { grant: { include: { client: true } } },
          });
          if (
            !row ||
            row.revokedAt ||
            row.grant.revokedAt ||
            row.grant.client.disabledAt ||
            row.expiresAt <= new Date()
          )
            return null;
          const role = await grantAuthority(prisma, row.grant);
          return role && typeof role === "object"
            ? { workspaceRole: role.role, accountId: row.grant.accountId }
            : null;
        };
        const width = 16;
        const rounds = 120;
        const strategies = {
          nested: { read: nested, times: [] as number[], ms: 0, matched: 0, statements: 0 },
          joined: { read: session.access, times: [] as number[], ms: 0, matched: 0, statements: 0 },
        };
        for (const variant of Object.values(strategies)) {
          for (let i = 0; i < 4; i++) await Promise.all(Array.from({ length: width }, () => variant.read()));
          const calls = vi.spyOn(Client.prototype, "query");
          try {
            await variant.read();
            variant.statements = calls.mock.calls.length;
          } finally {
            calls.mockRestore();
          }
        }
        for (let round = 0; round < rounds; round++) {
          const role = round % 20 < 10 ? "member" : "admin";
          if (round % 10 === 0)
            await prisma.teamMember.updateMany({ where: { workspaceId: accountId, userId }, data: { role } });
          const order = Object.values(strategies);
          if (round % 2 === 1) order.reverse();
          for (const variant of order) {
            const start = performance.now();
            await Promise.all(
              Array.from({ length: width }, async () => {
                const at = performance.now();
                const auth = await variant.read();
                variant.times.push(performance.now() - at);
                if (auth?.workspaceRole === role && auth.accountId === accountId) variant.matched++;
              }),
            );
            variant.ms += performance.now() - start;
          }
        }
        for (const [query, { times, ms, matched, statements }] of Object.entries(strategies)) {
          times.sort((a, b) => a - b);
          expect(matched).toBe(rounds * width);
          console.log(
            "CONNECTOR",
            JSON.stringify({
              query,
              width,
              matched,
              statements,
              rps: Math.round((1000 * matched) / ms),
              p50: times[Math.ceil(0.5 * matched) - 1].toFixed(2),
              p95: times[Math.ceil(0.95 * matched) - 1].toFixed(2),
              p99: times[Math.ceil(0.99 * matched) - 1].toFixed(2),
            }),
          );
        }
        expect(strategies.joined.statements).toBe(1);
      }, 120_000);
    }

    it("requires the same approval terms for both code and refresh", async () => {
      const ticket = await review();
      const code = await approve(ticket);
      publish({ redirect_uris: [redirectUri + "/elsewhere"] });
      expect((await exchange(code)).ok).toBe(false);
      publish();
      const initial = await exchange(code);
      if (!initial.ok) throw new Error(initial.error);
      expect(initial.tokens.refresh_token !== undefined).toBe(true);
      const rotate = () =>
        rotateRefreshToken({ clientId, refreshToken: initial.tokens.refresh_token, resource: mcpResource() });
      publish({ grant_types: ["authorization_code"] });
      expect((await rotate()).ok).toBe(false);
      publish();
      const next = await rotate();
      if (!next.ok) throw new Error(next.error);
      await revokeGrant(ticket.decisionId!, "user");
      expect(await authenticateOauthAccessToken(next.tokens.access_token)).toBeNull();
      expect(await prisma.oauthToken.count({ where: { grantId: ticket.decisionId, revokedAt: null } })).toBe(
        0,
      );
    });
    it("keeps old terms when a person approves a renewable version of the same app", async () => {
      publish({ grant_types: ["authorization_code"] });
      const first = await review();
      const code = await approve(first);
      publish();
      const recent = await approve(await review());
      expect((await exchange(code)).ok).toBe(false);
      const second = await exchange(recent);
      if (!second.ok) throw new Error(second.error);
      expect(Boolean(second.tokens.refresh_token)).toBe(true);
    });
    it("checks a demotion on disconnect and keeps the personal view private", async () => {
      const adminId = await person();
      try {
        const admin = { accountId, actorId: adminId, admin: true };
        const viewer = { accountId, actorId: userId, admin: false };
        await prisma.teamMember.create({ data: { workspaceId: accountId, userId: adminId, role: "admin" } });
        const team = await review();
        const code = await approve(team);
        const first = await exchange(code);
        if (!first.ok) throw new Error(first.error);
        const own = await review();
        await issueAuthorizationCode({ ...own, document: await reviewedDocument(own), accountId: userId });
        const detail = await listConnections(viewer, "workspace");
        expect(detail.items).toHaveLength(1);
        expect(detail.items[0]).toMatchObject({
          actor: "You",
          id: team.decisionId,
          app: "Lab editor",
          registration: "metadata",
          scopes: ["mcp"],
          host: "editor.fixture.test",
          status: "Renewable",
        });
        const serialized = JSON.stringify(detail);
        for (const field of [
          "tokenHash",
          "codeHash",
          "redirectUri",
          "clientId",
          "actorId",
          "userId",
          "sco_at_",
          "sco_rt_",
        ])
          expect(serialized.includes(field)).toBe(false);
        expect((await listConnections(admin, "workspace")).items).toHaveLength(1);
        expect((await listConnections({ ...admin, admin: false }, "workspace")).items).toHaveLength(0);
        expect((await listConnections(admin, "personal")).items).toHaveLength(0);
        expect((await listConnections(viewer, "personal")).items[0]).toMatchObject({
          status: "Pending",
          id: own.decisionId,
        });
        await expect(disconnect(admin, "personal", own.decisionId!)).rejects.toMatchObject({ status: 404 });
        await expect(disconnect(admin, "workspace", own.decisionId!)).rejects.toMatchObject({ status: 404 });
        const member = { workspaceId: accountId, userId: adminId };
        await prisma.teamMember.updateMany({ where: member, data: { role: "member" } });
        await expect(disconnect(admin, "workspace", team.decisionId!)).rejects.toMatchObject({ status: 404 });
        expect(await authenticateOauthAccessToken(first.tokens.access_token)).toBeTruthy();
        await prisma.teamMember.updateMany({ where: member, data: { role: "admin" } });
        const releases = await Promise.all([
          disconnect(admin, "workspace", team.decisionId!),
          disconnect(admin, "workspace", team.decisionId!),
        ]);
        expect(releases.filter((r) => r.changed)).toHaveLength(1);
        expect(await authenticateOauthAccessToken(first.tokens.access_token)).toBeNull();
        expect(await prisma.oauthGrant.findUnique({ where: { id: team.decisionId! } })).toMatchObject({
          revokedBy: adminId,
          revokedReason: "admin",
        });
        expect((await listConnections(viewer, "workspace")).items).toHaveLength(0);
        await disconnect(viewer, "personal", own.decisionId!);
        expect((await listConnections(viewer, "personal")).items).toHaveLength(0);
        await prisma.admetosWorkspace.update({
          where: { workspaceId: accountId },
          data: { endedAt: new Date() },
        });
        await expect(listConnections(admin, "workspace")).rejects.toMatchObject({ status: 403 });
        await expect(disconnect(viewer, "personal", own.decisionId!)).rejects.toMatchObject({ status: 403 });
      } finally {
        await prisma.user.deleteMany({ where: { id: adminId } });
      }
    });
    it("pages active grants without duplicates, even after the boundary row is removed", async () => {
      const viewer = { accountId, actorId: userId, admin: false };
      for (let i = 0; i < 12; i++) await approve(await review());
      const first = await listConnections(viewer, "workspace");
      expect(first.items.length).toBe(10);
      expect(first.next).toBeTruthy();
      await disconnect(viewer, "workspace", first.items.at(-1)!.id);
      const last = await listConnections(viewer, "workspace", first.next!);
      expect(last.next).toBeNull();
      expect(new Set([...first.items, ...last.items].map((g) => g.id)).size).toBe(12);
      await expect(listConnections(viewer, "workspace", "broken")).rejects.toMatchObject({ status: 400 });
    });
    it("omits offline access for a code-only editor and honors an operator disable", async () => {
      publish({ grant_types: ["authorization_code"] });
      const ticket = await review();
      const code = await approve(ticket);
      const result = await exchange(code);
      if (!result.ok) throw new Error(result.error);
      expect("refresh_token" in result.tokens).toBe(false);
      expect(await prisma.oauthToken.count({ where: { grantId: ticket.decisionId, kind: "refresh" } })).toBe(
        0,
      );
      const second = await review();
      await prisma.oauthClient.update({ where: { clientId }, data: { disabledAt: new Date() } });
      await expect(approve(second)).rejects.toThrow(ChangedClient);
      expect(await authorizationClient(clientId, userId)).toBeNull();
      expect(await authenticateOauthAccessToken(result.tokens.access_token)).toBeNull();
    });
  },
);
