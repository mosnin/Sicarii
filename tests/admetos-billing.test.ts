import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { addCredits, applyPlan, refillToAllotment, getBilling, withCredits } from "@/lib/credits";
import { opErrorMessage } from "@/lib/mcp/helpers";
import {
  configuration,
  validateChallenge,
  BillingError,
  asMicros,
  billing,
  unit,
  platformUnit,
} from "@/lib/wallet/client";
import { currentTarget } from "@/lib/wallet/authority";
import { authorized, freeze, thaw, migrate } from "@/lib/wallet/transfer";
import { agentBalance, status } from "@/lib/wallet/status";
import { beginFunding, closeFunding, purchaseMode, topUpChallenge } from "@/lib/wallet/fund";
import { backgroundWork, withMeterPrincipal } from "@/lib/wallet/context";
import { retryReceipt, sweepMeters } from "@/lib/wallet/meter";
import { TokenCache } from "@/lib/admetos/bus";
const issuer = "https://accounts.test",
  url = "https://billing.test";
const env = {
  ADMETOS_ISSUER: issuer,
  ADMETOS_CLIENT_ID: "scalar",
  ADMETOS_CLIENT_SECRET: "fixture",
  ADMETOS_BILLING_URL: url,
};
const id = () => randomUUID().replaceAll("-", "");
const agentId = "agt_scalar_0004";
const line = () => "led_" + id().slice(0, 24);
const expiration = () => new Date(Date.now() + 3600000).toISOString();
const ask = (orgId: string) => {
  const intentId = "tpi_" + id().slice(0, 24);
  return {
    x402Version: 1,
    error: "insufficient_funds",
    accepts: [
      {
        scheme: "exact",
        network: "base-sepolia",
        resource: url + "/v1/x402/" + intentId,
        maxAmountRequired: "1000000",
        description: "test funding quote",
        mimeType: "application/json",
        payTo: "receiver",
        maxTimeoutSeconds: 300,
        asset: "test",
        extra: {
          name: "USDC",
          version: "2",
          decimals: 6,
          credits: 1000,
          orgId,
          intentId,
          displayAmount: "1 USDC",
        },
      },
    ],
  };
};
const org = "org_" + id();
describe("Admetos wallet contract", () => {
  it("converts integer cents without losing a sub-cent remainder", () => {
    expect(unit).toBe(10 * platformUnit);
    for (const n of [0, 1, 9, 100, 999999, 2147483647]) expect(asMicros(n)).toBe(n * 10000);
    for (const n of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER]) expect(() => asMicros(n)).toThrow();
  });
  it("requires canonical origins, the right issuer and the exact operator review", () => {
    for (const value of [
      "",
      "http://elsewhere.test",
      "https://user@billing.test",
      url + "/other",
      url + "?args",
      url + "#a",
    ])
      expect(configuration({ ...env, ADMETOS_BILLING_URL: value })).toBeNull();
    expect(() => billing({ issuer: "https://other.test", orgId: org }, configuration(env))).toThrow();
    const entry = { issuer, orgId: org, userId: "original", credits: 141, validUntil: expiration() };
    for (const bad of [
      [],
      [entry, entry],
      [{ ...entry, credits: 142 }],
      [{ ...entry, userId: "new" }],
      [{ ...entry, issuer: "https://other.test" }],
      [{ ...entry, validUntil: "2000-01-01T00:00:00Z" }],
    ])
      expect(authorized({ issuer, orgId: org }, "original", 141, JSON.stringify(bad))).toBe(false);
    expect(authorized({ issuer, orgId: org }, "original", 141, JSON.stringify([entry]))).toBe(true);
  });
  it("only accepts the exact wallet, amount and settlement resource in a quote", () => {
    const body = ask(org);
    expect(validateChallenge(body, org, url, 1000)).toEqual(body);
    expect(() => validateChallenge(body, "org_other", url, 1000)).toThrow();
    expect(() => validateChallenge(body, org, url, 1001)).toThrow();
    for (const delta of [
      { resource: "https://another.test/v1/x402/one" },
      { maxAmountRequired: "1000001" },
      { scheme: "other" },
      { extra: { ...body.accepts[0].extra, decimals: 5 } },
    ]) {
      expect(() =>
        validateChallenge({ ...body, accepts: [{ ...body.accepts[0], ...delta }] }, org, url, 1000),
      ).toThrow();
    }
  });
  it("preserves the authenticated challenge for agents, refuses a cap without offering payment", async () => {
    const payment = {
      ...ask(org),
      shortfallMicros: 10_000,
      message: "the workspace wallet cannot cover this",
    };
    const platform = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe("error");
      if (String(input) === issuer + "/oauth2/token") {
        const payload = new URLSearchParams(String(init?.body));
        expect(payload.get("resource")).toBe("urn:admetos:billing");
        expect(payload.get("scope")).toBe("wallet:charge");
        expect(payload.get("org")).toBe(org);
        return Response.json({ access_token: "fixture" });
      }
      return Response.json(payment, { status: 402 });
    });
    const api = billing({ issuer, orgId: org }, configuration(env), {
      fetch: platform,
      cache: new TokenCache(),
      now: Date.now,
    });
    const insufficient = await api.hold({}).catch((e) => e);
    if (!(insufficient instanceof BillingError)) throw new Error("expected wallet challenge");
    expect(JSON.parse(opErrorMessage(insufficient))).toEqual(payment);
    platform.mockResolvedValueOnce(Response.json({ error: "budget_exceeded" }, { status: 403 }));
    const rejected = await api.hold({}).catch((e) => e);
    if (!(rejected instanceof BillingError)) throw new Error("expected denied hold");
    expect(rejected).toMatchObject({ known: true, status: 403 });
    expect(opErrorMessage(rejected)).not.toMatch(/buy_credits|x402|checkout/);
    expect(platform).toHaveBeenCalledTimes(3);
  });
});
describe.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1")(
  "shared settlement and recovery on PostgreSQL",
  () => {
    let orgId: string, userId: string;
    let credits: number;
    let queries: Array<{ path: string; body: Record<string, unknown> }>;
    let state: { imported: boolean; fault: string; charge: number; ledger: string; importLine: string };
    let remoteHook: () => Promise<void>;
    const admin = () => ({ userId, actor: "human:" + userId });
    const statement = () => status(admin(), true, { limit: 10, queue: "all" });
    const local = () => prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const agent = <T>(fn: () => T, identity = agentId) =>
      withMeterPrincipal({ userId, actor: "mcp:admetos:" + identity, surface: "mcp" }, fn);
    const bill = (run?: () => void) =>
      agent(() =>
        withCredits(
          userId,
          "find_companies",
          async (pay) => {
            run?.();
            await pay({ units: 2, ref: "private@example.test" });
            return true;
          },
          { count: 3, requestKey: "one" },
        ),
      );
    const transfer = async () => {
      await freeze(admin(), credits);
      return migrate(admin(), credits);
    };
    const called = (suffix: string) => queries.filter((q) => q.path.endsWith(suffix));
    const wallet = () => {
      const available = 999 + (state.imported ? credits * unit : 0) - state.charge;
      return {
        orgId,
        currency: "USD",
        balanceMicros: available,
        heldMicros: 0,
        availableMicros: available,
        availableCredits: Math.floor(available / platformUnit),
      };
    };
    beforeEach(async () => {
      for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
      orgId = "org_" + id();
      credits = 141;
      userId = (
        await prisma.user.create({
          data: {
            clerkId: id(),
            email: id() + "@example.test",
            plan: "free",
            creditsRemaining: credits,
            creditsResetAt: new Date(expiration()),
          },
        })
      ).id;
      await prisma.admetosWorkspace.create({ data: { workspaceId: userId, orgId, issuer } });
      await prisma.teamMember.create({ data: { workspaceId: userId, userId, role: "admin" } });
      vi.stubEnv(
        "SCALAR_WALLET_IMPORTS",
        JSON.stringify([{ userId, orgId, issuer, credits, validUntil: expiration() }]),
      );
      state = { imported: false, fault: "", charge: 0, ledger: line(), importLine: line() };
      queries = [];
      remoteHook = async () => {};
      const holds = new Map<
        string,
        {
          id: string;
          amountMicros: number;
          agentId: string | null;
          meter: string;
          capturedMicros: number;
          expiresAt: string;
          state: string;
          remainingMicros: number;
        }
      >();
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit) => {
        const u = new URL(String(input));
        if (u.origin === issuer && u.pathname === "/oauth2/token") {
          const req = new URLSearchParams(String(init?.body));
          if (req.get("org") !== orgId || req.get("resource") !== "urn:admetos:billing")
            throw Error("wrong token");
          return Response.json({ access_token: req.get("scope") });
        }
        if (u.origin !== url || !u.pathname.startsWith("/v1/")) throw Error("unexpected request");
        const path = u.pathname.slice(4);
        const token = new Headers(init.headers).get("authorization");
        if (token !== "Bearer " + (["wallet", "challenges"].includes(path) ? "wallet:read" : "wallet:charge"))
          throw Error("wrong scope");
        const body = JSON.parse(String(init.body ?? "{}"));
        queries.push({ path, body });
        if (state.fault === "offline") throw Error("biller unavailable");
        if (path === "wallet")
          return Response.json({
            wallet: { ...wallet(), ...(state.fault === "other" ? { orgId: "org_other" } : {}) },
          });
        if (path === "challenges") return Response.json({ challenge: ask(orgId) });
        if (path === "imports") {
          state.imported = true;
          if (state.fault === "lost-import") throw Error("response lost");
          return Response.json({
            wallet: wallet(),
            entry: {
              id: state.importLine,
              amountMicros: body.micros,
              heldMicros: 0,
              app: "scalar",
              agentId: null,
              holdId: null,
              kind: "import",
              meter: null,
              quantity: null,
              ref: state.fault === "wrong-wallet" ? "elsewhere" : body.legacyWalletId,
            },
          });
        }
        if (path === "holds") {
          if (state.fault === "budget")
            return Response.json({ error: "over_per_action_cap" }, { status: 403 });
          if (state.fault === "lost-hold") throw Error("no receipt");
          if (state.fault === "short")
            return Response.json(
              { ...ask(orgId), shortfallMicros: 2, message: "insufficient" },
              { status: 402 },
            );
          const hold = {
            id: "hld_" + id().slice(0, 24),
            amountMicros: body.micros,
            agentId: body.agentId ?? null,
            meter: body.meter,
            capturedMicros: 0,
            expiresAt: expiration(),
            state: "open",
            remainingMicros: body.micros,
          };
          holds.set(hold.id, hold);
          await remoteHook();
          return Response.json({
            hold: { ...hold, ...(state.fault === "mismatch" ? { agentId: null } : {}) },
          });
        }
        const hold = holds.get(path.split("/")[1]);
        if (!hold) throw Error("missing hold");
        if (path.endsWith("/release")) {
          if (hold.state === "captured") throw Error("invalid release");
          hold.state = "released";
          hold.remainingMicros = 0;
          return Response.json({ hold });
        }
        if (path.endsWith("/capture")) {
          if (hold.state === "released") throw Error("invalid capture");
          if (hold.state === "open") state.charge += body.micros;
          hold.state = "captured";
          hold.remainingMicros = 0;
          hold.capturedMicros = body.micros;
          if (state.fault === "lost-capture") throw Error("response lost");
          return Response.json({
            hold,
            entry: {
              app: "scalar",
              id: state.ledger,
              kind: "capture",
              amountMicros: -body.micros,
              heldMicros: -body.micros,
              agentId: hold.agentId,
              holdId: hold.id,
              meter: body.meter,
              quantity: state.fault === "quantity" ? "bad" : body.quantity,
              ref: null,
            },
          });
        }
        return Response.json({ hold });
      });
    });
    afterEach(async () => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      if (userId) await prisma.user.delete({ where: { id: userId } });
    });
    it("keeps the original read-only, retries import with the same identity and never rounds up", async () => {
      await freeze(admin(), credits);
      expect(await local()).toMatchObject({ walletState: "frozen" });
      await expect(bill()).rejects.toMatchObject({ status: 409 });
      await thaw(admin(), credits);
      expect((await local()).walletState).toBe("local");
      state.fault = "lost-import";
      await expect(transfer()).rejects.toMatchObject({ status: 503 });
      expect(await local()).toMatchObject({ walletState: "frozen" });
      await expect(thaw(admin(), credits)).rejects.toMatchObject({ status: 409 });
      state.fault = "";
      const done = await migrate(admin(), credits);
      expect(done.ledgerId).toBe(state.importLine);
      expect((await migrate(admin(), credits)).ledgerId).toBe(done.ledgerId);
      const imports = called("imports");
      expect(imports).toHaveLength(2);
      expect(imports[0]).toEqual(imports[1]);
      expect(imports[0].body).toMatchObject({ legacyWalletId: userId, micros: 1410000 });
      await prisma.user.update({ where: { id: userId }, data: { creditsResetAt: new Date(0) } });
      await expect(addCredits(userId, 1, { action: "grant" })).rejects.toMatchObject({ status: 409 });
      await expect(applyPlan(userId, "pro", { ref: "test" })).rejects.toMatchObject({ status: 409 });
      await expect(refillToAllotment(userId, "free")).rejects.toMatchObject({ status: 409 });
      await expect(beginFunding(userId, "stripe")).rejects.toMatchObject({ status: 409 });
      expect(await getBilling(userId)).toMatchObject({
        creditsRemaining: 141,
        availableMicros: 1410999,
        creditsResetAt: null,
      });
      expect(await local()).toMatchObject({ creditsRemaining: 141, walletState: "shared", plan: "free" });
      expect(await purchaseMode(userId)).toBe("admetos");
    });
    it("never transfers more, less or to another wallet", async () => {
      await expect(freeze(admin(), credits + 1)).rejects.toMatchObject({ status: 409 });
      await prisma.user.update({ where: { id: userId }, data: { plan: "starter" } });
      await expect(freeze(admin(), credits)).rejects.toMatchObject({ status: 409 });
      await prisma.user.update({ where: { id: userId }, data: { plan: "free" } });
      state.fault = "other";
      await expect(freeze(admin(), credits)).rejects.toMatchObject({ status: 502 });
      state.fault = "wrong-wallet";
      await expect(transfer()).rejects.toMatchObject({ status: 502 });
      expect((await local()).walletState).toBe("frozen");
    });
    it("admits one funding attempt across callers and blocks freeze while funding or reservations are open", async () => {
      const nonce = "nonce:" + id();
      const rows = await Promise.allSettled(
        Array.from({ length: 8 }, () => beginFunding(userId, "x402", nonce)),
      );
      expect(rows.filter((x) => x.status === "fulfilled")).toHaveLength(1);
      await expect(freeze(admin(), credits)).rejects.toMatchObject({ status: 409 });
      const open = await prisma.salesFunding.findFirstOrThrow({ where: { userId } });
      await closeFunding(userId, open.id, "x402");
      await expect(beginFunding(userId, "x402", nonce)).rejects.toMatchObject({ status: 409 });
      await withCredits(userId, "remember", async () => {
        await expect(freeze(admin(), credits)).rejects.toMatchObject({ status: 409 });
      });
      await transfer();
    });
    it.each(["budget", "short", "lost-hold", "mismatch", "offline"])(
      "prevents provider calls after %s",
      async (fault) => {
        await transfer();
        state.fault = fault;
        const run = vi.fn();
        await expect(bill(run)).rejects.toMatchObject({
          status: { budget: 403, short: 402, "lost-hold": 503, mismatch: 502, offline: 503 }[fault],
        });
        expect(run).not.toHaveBeenCalled();
        expect(called("capture")).toHaveLength(0);
        expect((await local()).creditsRemaining).toBe(141);
        const meter = await prisma.salesMeter.findFirstOrThrow({ where: { userId } });
        expect(meter.state).toBe(["budget", "short"].includes(fault) ? "declined" : "unconfirmed");
      },
    );
    it("rechecks the principal when a hold arrives after revocation", async () => {
      await transfer();
      remoteHook = async () => {
        await prisma.admetosAgentBlock.create({ data: { workspaceId: userId, agentId, reason: "test" } });
      };
      const effect = vi.fn();
      await expect(bill(effect)).rejects.toMatchObject({ status: 403 });
      expect(effect).not.toHaveBeenCalled();
      expect(called("release")).toHaveLength(1);
      expect(called("capture")).toHaveLength(0);
    });
    it.each(["lost-capture", "quantity"])(
      "reconciles a %s without a new effect or release",
      async (fault) => {
        await transfer();
        state.fault = fault;
        const work = vi.fn();
        await expect(bill(work)).rejects.toMatchObject({ status: 503 });
        await expect(bill(work)).rejects.toMatchObject({ status: 409 });
        const record = await prisma.salesMeter.findFirstOrThrow({ where: { userId } });
        expect(record).toMatchObject({ agentId, ceiling: 36, units: 2, state: "capturing", retries: 1 });
        state.fault = "";
        await prisma.salesMeter.update({ where: { id: record.id }, data: { nextCheckAt: new Date(0) } });
        await Promise.all([sweepMeters(), sweepMeters(), retryReceipt(userId, record.id)]);
        const settled = await statement();
        expect(settled.charges?.items[0]).toMatchObject({
          credits: 24,
          state: "paid",
          ledgerId: state.ledger,
        });
        expect(settled.balance).toMatchObject({ availableMicros: 1170999, creditsRemaining: 117 });
        expect(called("holds")).toHaveLength(1);
        const captures = called("capture");
        expect(captures).toHaveLength(2);
        expect(captures[0]).toEqual(captures[1]);
        expect(called("release")).toHaveLength(0);
        expect(work).toHaveBeenCalledOnce();
        expect(state.charge).toBe(240000);
        const me = await agent(() => agentBalance(userId, { recent: 1 }));
        expect(me.receipts?.items[0].id).toBe(record.id);
        const peer = await agent(() => agentBalance(userId, { recent: 1 }), "agt_scalar_0008");
        expect(peer.receipts?.items).toEqual([]);
        expect(JSON.stringify([queries, settled, me])).not.toMatch(
          /private@example|actorHash|requestHash|client_secret/,
        );
      },
    );
    it("keeps billing read failures separate from a zero balance", async () => {
      await transfer();
      state.fault = "offline";
      await expect(getBilling(userId)).rejects.toMatchObject({ status: 503 });
      expect((await statement()).balance).toBeNull();
      state.fault = "";
      await prisma.admetosWorkspace.updateMany({
        where: { workspaceId: userId },
        data: { endedAt: new Date() },
      });
      await expect(prisma.$transaction((tx) => currentTarget(tx, userId))).rejects.toMatchObject({
        status: 403,
      });
      await expect(bill()).rejects.toMatchObject({ status: 403 });
      expect(called("holds")).toHaveLength(0);
    });
    it("issues payment instructions for the chosen amount, refuses signed platform payments through Scalar", async () => {
      await transfer();
      const challenge = await topUpChallenge(userId, 100, false);
      expect(challenge.accepts[0].extra).toMatchObject({ credits: 1000, orgId });
      await expect(topUpChallenge(userId, 100, true)).rejects.toMatchObject({ status: 409 });
      expect(called("challenges")).toHaveLength(1);
    });
    it("observes the spending switch for autonomous work", async () => {
      await transfer();
      await prisma.outreachSettings.create({ data: { userId, agentMayBuy: false } });
      await expect(bill()).rejects.toMatchObject({ status: 403 });
      await expect(
        backgroundWork("radar", () => withCredits(userId, "monitor_run", async (pay) => pay())),
      ).rejects.toMatchObject({ status: 403 });
      expect(called("holds")).toHaveLength(0);
    });
  },
);
