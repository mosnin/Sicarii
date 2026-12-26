import { randomBytes, randomUUID } from "node:crypto";
import { beforeEach, afterEach, expect, it, describe, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { operations } from "@/lib/sales/operations";
import * as mail from "@/lib/sales/domains";
import { verifyIdentity } from "@/lib/sales/domain-provision";
import { registrationResult } from "@/lib/sales/registrar";
import { openJson, seal } from "@/lib/outreach/secret-box";
import { lockMembership } from "@/lib/sales/authority";
import type { Caller } from "@/lib/sales/work";

const issuer = "https://accounts.test";
const domain = "example.test";
const username = "sales";
const email = username + "@" + domain;
const future = () => new Date(Date.now() + 31536000000).toISOString();
const id = () => randomUUID().replaceAll("-", "");
const registration = () => ({
  domain_name: domain,
  status: "active",
  auto_renew: false,
  expires_at: future(),
});
const workflow = (state: string) => ({
  state,
  completed: state === "succeeded" || state === "failed",
  context: {
    domain_name: domain,
    ...(state === "succeeded" ? { registration: registration() } : {}),
    confirmation_sent_to: "private@example.test",
  },
  links: { self: "https://untrusted.invalid/status" },
});

describe("provider registration receipts", () => {
  it.each(["in_progress", "pending", "action_required", "blocked", "succeeded", "failed"])(
    "maps %s",
    (state) => {
      const r = registrationResult(domain, workflow(state));
      expect(r.state).toBe(state);
      expect(r.expiresAt !== null).toBe(state === "succeeded");
      expect(JSON.stringify(r)).not.toMatch(/untrusted|private|example.test/);
    },
  );
  it("rejects malformed, conflicting, renewed and expired receipts", () => {
    const success = workflow("succeeded");
    for (const raw of [
      {},
      { ...success, state: "maybe" },
      { ...success, completed: false },
      { ...success, context: { domain_name: "other.test", registration: registration() } },
      ...[
        { domain_name: "other.test" },
        { expires_at: "2020-01-01T00:00:00Z" },
        { status: "inactive" },
        { auto_renew: true },
      ].map((changes) => ({
        ...success,
        context: { domain_name: domain, registration: { ...registration(), ...changes } },
      })),
    ])
      expect(() => registrationResult(domain, raw)).toThrow();
  });
  it("requires feedback, inbound mail and a valid DNS record set", () => {
    const base = {
      domain,
      domainId: "dom_123",
      status: "VERIFIED",
      inboundEnabled: true,
      feedbackEnabled: true,
      records: [],
    };
    expect(verifyIdentity(base, domain)).toBe(false);
    for (const input of [
      { domain: "other.test" },
      { domainId: "dom_456" },
      { inboundEnabled: undefined },
      { feedbackEnabled: undefined },
      { inboundEnabled: false },
      { feedbackEnabled: false },
    ])
      expect(() => verifyIdentity({ ...base, ...input }, domain, base.domainId)).toThrow();
    expect(
      verifyIdentity(
        { ...base, records: [{ type: "MX", name: domain, value: "example.test", status: "INVALID" }] },
        domain,
      ),
    ).toBe(false);
  });
});

describe.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1")("mailbox decisions in PostgreSQL", () => {
  let admin: Caller, agent: Caller, owner: string;
  let events: string[],
    receipt: string,
    orderState: string,
    accountState: string,
    approved: boolean,
    fee: string;
  let provider: (name: string, init: RequestInit) => Promise<Response | undefined>;
  const request = (name = username) => mail.requestDomain(agent, { domain, username: name });
  const user = () => ({ userId: owner });
  const checkNow = async (id: string) =>
    prisma.salesDomain.update({ where: { id }, data: { nextCheckAt: new Date(0) } });
  const block = async () =>
    prisma.$transaction(async (tx) => {
      await lockMembership(tx, owner);
      await tx.admetosAgentBlock.create({
        data: { workspaceId: owner, agentId: agent.actor.split(":").at(-1)!, reason: "test" },
      });
    });
  const createApproved = async () => {
    approved = true;
    const q = await request();
    const a = await mail.approveMailbox(admin, q.id);
    expect(a.state).toBe("approved");
    return q;
  };

  beforeEach(async () => {
    vi.stubEnv("ADMETOS_ISSUER", issuer);
    vi.stubEnv("MAILBOX_SECRET_KEY", randomBytes(32).toString("hex"));
    owner = (
      await prisma.user.create({
        data: {
          clerkId: "test-" + id(),
          email: id() + "@example.test",
          agentMailApiKey: seal("key_for_test"),
        },
      })
    ).id;
    admin = { userId: owner, actor: "human:" + owner };
    agent = { userId: owner, actor: "mcp:admetos:agt_" + id() };
    await prisma.admetosWorkspace.create({ data: { workspaceId: owner, orgId: "org_" + id(), issuer } });
    await prisma.teamMember.create({ data: { workspaceId: owner, userId: owner, role: "admin" } });
    vi.stubEnv("SCALAR_REGISTRAR_WORKSPACE", owner);
    vi.stubEnv("SCALAR_REGISTRAR_ACCOUNT", "lab");
    vi.stubEnv("SCALAR_REGISTRAR_TOKEN", "token_for_test");
    events = [];
    receipt = "";
    approved = false;
    fee = "8.57";
    orderState = "in_progress";
    accountState = "succeeded";
    provider = async () => undefined;
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
      const u = new URL(input);
      const isCloudflare = u.origin === "https://api.cloudflare.com";
      expect(init.redirect).toBe("error");
      expect(new Headers(init.headers).get("authorization")).toBe(
        "Bearer " + (isCloudflare ? "token_for_test" : "key_for_test"),
      );
      const base = isCloudflare
        ? "https://api.cloudflare.com/client/v4/accounts/lab/registrar/"
        : "https://api.agentmail.to/v0/";
      expect(input.startsWith(base)).toBe(true);
      const name = init.method + " " + decodeURIComponent(input.slice(base.length));
      events.push(name);
      const custom = await provider(name, init);
      if (custom) return custom;
      const ok = (result: object, status = 200) => Response.json({ success: true, result }, { status });
      if (name === "POST domain-check")
        return ok({
          domains: [
            {
              name: domain,
              tier: "standard",
              registrable: true,
              pricing: { currency: "USD", registration_cost: fee },
            },
          ],
        });
      if (name === "POST registrations") {
        expect(JSON.parse(String(init.body))).toEqual({
          domain_name: domain,
          years: 1,
          privacy_mode: "redaction",
          auto_renew: false,
          acknowledgements: { fees: { currency: "USD", registration_fee: 8.57 } },
        });
        expect(new Headers(init.headers).get("prefer")).toBe("respond-async");
        return ok(workflow(orderState), orderState === "succeeded" ? 201 : 202);
      }
      if (name === "GET registrations/" + domain + "/registration-status") return ok(workflow(accountState));
      if (name === "POST domains/dom_123/verify") return new Response(null, { status: 204 });
      if (["POST domains", "GET domains/dom_123", "GET domains/" + domain].includes(name))
        return Response.json({
          domain,
          domain_id: "dom_123",
          status: approved ? "VERIFIED" : "PENDING",
          feedback_enabled: true,
          inbound_enabled: true,
          records: [
            {
              type: "MX",
              name: domain,
              value: "mail.example.test",
              priority: 10,
              status: approved ? "VALID" : "MISSING",
            },
          ],
        });
      if (name === "POST inboxes") receipt = JSON.parse(String(init.body)).client_id;
      if (name === "POST inboxes" || name === "GET inboxes/" + email)
        return Response.json({ inbox_id: email, email, client_id: receipt, status: "active" });
      throw Error("Unexpected route " + name);
    });
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await prisma.admetosAgentBlock.deleteMany({ where: { workspaceId: owner } });
    await prisma.user.delete({ where: { id: owner } });
  });

  it("serializes one registration for a shared domain across several addresses and workers", async () => {
    const rows = await Promise.all(
      Array.from({ length: 8 }, (_, i) => request(i % 2 === 0 ? "alice" : "bob")),
    );
    expect(new Set(rows.map((r) => r.id)).size).toBe(2);
    const runs = await Promise.allSettled(rows.map((r) => mail.buy(admin, { id: r.id, cents: 857, domain })));
    expect(runs.filter((v) => v.status === "fulfilled")).toHaveLength(1);
    expect(events.filter((v) => v === "POST registrations")).toHaveLength(1);
    const current = await mail.domains(admin);
    expect(current.filter((r) => r.state === "check_registration")).toHaveLength(1);
    const a = current.find((r) => r.state === "check_registration")!;
    const b = current.find((r) => r.state === "requested")!;
    await expect(mail.approveMailbox(admin, b.id)).rejects.toThrow(/registration/);
    await expect(mail.checkRegistration(admin, a.id)).rejects.toMatchObject({ status: 429 });
    expect(events.filter((v) => v === "POST domains")).toHaveLength(0);
    for (const state of ["blocked", "action_required", "succeeded"]) {
      accountState = state;
      await checkNow(a.id);
      expect(await mail.checkRegistration(admin, a.id)).toMatchObject({ registrationStatus: state });
    }
    const history = await mail.domainHistory(admin, { id: a.id });
    expect(history.items.map((r) => r.revision)).toEqual([8, 7, 6, 5, 4, 3, 2, 1, 0]);
    expect(JSON.stringify(history)).not.toMatch(/private|untrusted|human:|token_for_test|key_for_test/);
    await expect(mail.quote(admin, b.id)).rejects.toThrow(/order/);
    expect((await mail.approveMailbox(admin, b.id)).state).toBe("dns");
    expect(events.filter((v) => v === "POST registrations")).toHaveLength(1);
  });
  it.each(["dns", "approved", "connected"])(
    "preserves %s progress while confirming an older purchase",
    async (state) => {
      const { id } = await request();
      await prisma.salesDomain.update({ where: { id }, data: { state, maxCents: 857 } });
      accountState = "pending";
      expect(await mail.checkRegistration(admin, id)).toMatchObject({ state, registrationStatus: "pending" });
      await checkNow(id);
      accountState = "succeeded";
      expect(await mail.checkRegistration(admin, id)).toMatchObject({
        state,
        registrationStatus: "succeeded",
      });
      await expect(mail.checkRegistration(admin, id)).rejects.toThrow("No registration");
      expect(events).not.toContain("POST registrations");
    },
  );
  it("serializes an owned domain setup before contacting AgentMail", async () => {
    const a = await request(),
      b = await request("other");
    let blocked = false;
    provider = async (name) => {
      if (name === "POST domains") {
        try {
          await mail.buy(admin, { id: b.id, domain, cents: 857 });
        } catch {
          blocked = true;
        }
      }
      return undefined;
    };
    await mail.approveMailbox(admin, a.id);
    expect(blocked).toBe(true);
    expect(events).not.toContain("POST registrations");
  });
  it("recovers a lost registrar response through the exact status route only", async () => {
    const { id } = await request();
    const order = { id, domain, cents: 857 };
    provider = async (name) => {
      if (name === "POST registrations") throw Error("lost");
      return undefined;
    };
    await expect(mail.buy(admin, order)).rejects.toThrow(/registration/);
    await expect(mail.buy(admin, order)).rejects.toThrow();
    await expect(mail.approveMailbox(admin, id)).rejects.toThrow();
    await checkNow(id);
    expect(await mail.checkRegistration(admin, id)).toMatchObject({
      state: "registered",
      registrationStatus: "succeeded",
    });
    expect(events.filter((v) => v === "POST registrations")).toHaveLength(1);
    expect(events.filter((v) => v.startsWith("GET "))).toEqual([
      "GET registrations/example.test/registration-status",
    ]);
  });
  it("leaves a terminal refusal in review without a new order", async () => {
    const { id } = await request();
    await mail.buy(admin, { id, domain, cents: 857 });
    await checkNow(id);
    accountState = "failed";
    expect(await mail.checkRegistration(admin, id)).toMatchObject({ state: "registration_failed" });
    await expect(mail.checkRegistration(admin, id)).rejects.toThrow();
    await expect(mail.approveMailbox(admin, id)).rejects.toThrow();
    await expect(mail.buy(admin, { id, domain, cents: 857 })).rejects.toThrow();
    expect(events.filter((v) => v === "POST registrations")).toHaveLength(1);
  });
  it("handles synchronous registration and a 204 DNS trigger before reading current records", async () => {
    orderState = "succeeded";
    const { id } = await request();
    expect(await mail.buy(admin, { id, domain, cents: 857 })).toMatchObject({ state: "registered" });
    const dns = await mail.approveMailbox(admin, id);
    expect(dns.state).toBe("dns");
    expect(dns.records[0]).toMatchObject({ type: "MX", priority: 10, status: "MISSING" });
    expect(await mail.dnsRecords(admin, id)).toMatchObject({ verified: false });
    expect(events.filter((v) => v.startsWith("POST domains/"))).toHaveLength(0);
    approved = true;
    expect(await mail.approveMailbox(admin, id)).toMatchObject({ state: "approved", verified: true });
    expect(events.slice(-2)).toEqual(["POST domains/dom_123/verify", "GET domains/dom_123"]);
    await mail.withdrawApproval(admin, id);
    await expect(mail.provision(agent, id)).rejects.toThrow(/admin/);
    expect(events).not.toContain("POST inboxes");
  });
  it("respects quote changes, decimal precision, account and operator", async () => {
    const { id } = await request();
    await expect(mail.quote(agent, id)).rejects.toMatchObject({ status: 403 });
    expect(events).toHaveLength(0);
    const initial = await mail.quote(admin, id);
    expect(initial.cents).toBe(857);
    fee = "8.58";
    await expect(mail.buy(admin, { id, ...initial })).rejects.toThrow("changed");
    for (fee of ["0", "100.01", "8.5701", "8e1", "-2", " 2.0"]) {
      await expect(mail.quote(admin, id)).rejects.toThrow(/standard USD quote/);
    }
    vi.stubEnv("SCALAR_REGISTRAR_WORKSPACE", "different");
    await expect(mail.quote(admin, id)).rejects.toThrow(/unavailable/);
    expect(events).not.toContain("POST registrations");
  });
  it.each([
    "changed credential",
    "expired approval",
    "demotion",
    "revoked agent",
    "dns loss",
    "withdrawn during check",
  ])("stops %s before inbox creation", async (cause) => {
    const { id } = await createApproved();
    if (cause === "changed credential")
      await prisma.user.update({ where: { id: owner }, data: { agentMailApiKey: seal("replacement") } });
    if (cause === "expired approval")
      await prisma.salesDomain.update({ where: { id }, data: { approvedUntil: new Date(0) } });
    if (cause === "demotion")
      await prisma.teamMember.update({
        where: { workspaceId_userId: { workspaceId: owner, userId: owner } },
        data: { role: "member" },
      });
    if (cause === "revoked agent") await block();
    if (cause === "dns loss") approved = false;
    if (cause === "withdrawn during check")
      provider = async (name) => {
        if (name.startsWith("GET domains/")) await mail.withdrawApproval(admin, id);
        return undefined;
      };
    await expect(mail.provision(agent, id)).rejects.toThrow();
    expect(events).not.toContain("POST inboxes");
    expect(await prisma.mailbox.count({ where: user() })).toBe(0);
  });

  it("admits one paid provision, snapshots no provider key, and reuses the paused result", async () => {
    const { id } = await createApproved();
    await Promise.allSettled(Array.from({ length: 16 }, () => mail.provision(agent, id)));
    expect(events.filter((v) => v === "POST inboxes")).toHaveLength(1);
    expect(await mail.provision(agent, id)).toEqual({ state: "connected", status: "PAUSED" });
    expect(await prisma.mailbox.count({ where: user() })).toBe(1);
    const row = await prisma.mailbox.findFirstOrThrow({ where: user() });
    expect(row.warmupStartedAt).toBeNull();
    expect(openJson(row.credentials)).toEqual({ inbox: email, domainId: "dom_123", requestId: id });
    const list = await mail.domains(agent);
    expect(list).toMatchObject([{ inbox: "PAUSED" }]);
    expect(JSON.stringify(list)).not.toMatch(
      /key_for_test|token_for_test|agentId|providerKeyTag|dom_123|approvedBy/,
    );
  });
  it.each(["timeout", "revoked", "wrong receipt", "no client id"])(
    "reconciles %s only from a matching provider read",
    async (cause) => {
      const { id } = await createApproved();
      provider = async (name) => {
        if (name !== "POST inboxes") return;
        receipt = id;
        if (cause === "timeout") throw Error("lost");
        if (cause === "revoked") await block();
        if (cause === "no client id") return Response.json({ inbox_id: email, email });
        if (cause === "wrong receipt")
          return Response.json({ inbox_id: email, email: "another@example.test", client_id: id });
        return undefined;
      };
      await expect(mail.provision(agent, id)).rejects.toThrow();
      expect(await prisma.mailbox.count({ where: user() })).toBe(0);
      expect((await mail.domains(admin))[0].state).toBe("provisioning");
      await expect(mail.provision(admin, id)).rejects.toThrow(/unconfirmed/);
      await expect(mail.reconcileInbox(agent, id)).rejects.toMatchObject({ status: 403 });
      receipt = "another-client";
      await expect(mail.reconcileInbox(admin, id)).rejects.toThrow(/identity/);
      receipt = id;
      expect(await mail.reconcileInbox(admin, id)).toMatchObject({ state: "connected", status: "PAUSED" });
      expect(events.filter((v) => v === "POST inboxes")).toHaveLength(1);
      expect(await prisma.mailbox.count({ where: user() })).toBe(1);
    },
  );
  it("waits through propagation and asks for new approval if the request never landed", async () => {
    const { id } = await createApproved();
    provider = async (name) => {
      if (name === "POST inboxes") throw Error("lost");
      if (name.startsWith("GET inboxes")) return Response.json({}, { status: 404 });
      return undefined;
    };
    await expect(mail.provision(agent, id)).rejects.toThrow();
    await expect(mail.reconcileInbox(admin, id)).rejects.toThrow(/unconfirmed/);
    await prisma.salesDomain.update({
      where: { id },
      data: { provisionStartedAt: new Date(Date.now() - 180000) },
    });
    expect(await mail.reconcileInbox(admin, id)).toMatchObject({ state: "dns", absent: true });
    await expect(mail.provision(agent, id)).rejects.toThrow();
    expect(events.filter((v) => v === "POST inboxes")).toHaveLength(1);
  });
  it("uses the same scoped review filters for mobile, Operations and MCP, including disconnected addresses", async () => {
    const data = (userId: string) => ({ userId, requestedBy: admin.actor, domain });
    const other = await prisma.user.create({ data: { clerkId: id(), email: id() + "@example.test" } });
    try {
      const near = new Date(Date.now() + 29 * 86400_000);
      const records = [
        { state: "requested", address: "new@" + domain },
        { state: "connected", address: "lost@" + domain },
        { state: "connected", address: "unrelated@" + domain },
        { state: "connected", address: email },
        { state: "connected", address: "check@" + domain, maxCents: 857 },
        {
          state: "connected",
          address: "lapsed@" + domain,
          maxCents: 857,
          registrationStatus: "succeeded",
          registeredUntil: new Date(0),
        },
        { state: "provisioning", address: "pending@" + domain },
        {
          state: "registration_failed",
          address: "denied@" + domain,
          maxCents: 857,
          registrationStatus: "failed",
        },
        {
          state: "dns",
          address: "dns@" + domain,
          maxCents: 857,
          registrationStatus: "succeeded",
          registeredUntil: near,
        },
        { state: "cancelled", address: "inactive@" + domain },
      ];
      await prisma.salesDomain.createMany({
        data: records.flatMap((row) => [owner, other.id].map((userId) => ({ ...data(userId), ...row }))),
      });
      await prisma.mailbox.createMany({
        data: [
          { userId: owner, email, provider: "AGENTMAIL", credentials: "sealed" },
          { userId: other.id, email: "lost@" + domain, provider: "AGENTMAIL", credentials: "sealed" },
          { userId: owner, email: "unrelated@" + domain, provider: "SMTP", credentials: "sealed" },
        ],
      });
      const expected = {
        setup: ["new"],
        dns: ["dns"],
        registration: ["check", "denied", "lapsed"],
        recovery: ["lost", "pending", "unrelated"],
        renewal: ["dns"],
      };
      for (const [queue, names] of Object.entries(expected)) {
        const filter = mail.page.parse({ queue });
        const human = await mail.mailboxPage(admin, filter, true);
        const agentRows = await mail.domains(agent, filter);
        expect(human.domains).toEqual(agentRows);
        expect(agentRows.map((row) => row.address.split("@")[0]).sort()).toEqual(names);
      }
      const report = await operations(admin, {});
      expect(report.review).toMatchObject({
        domains: 1,
        dns: 1,
        registrationReview: 3,
        inboxRecovery: 3,
        renewals: 1,
      });
      expect(JSON.stringify(report)).not.toContain(domain);
      expect(mail.page.safeParse({ queue: "unknown" }).success).toBe(false);
      expect(await mail.domains(agent, { queue: "recovery", q: "lost" })).toMatchObject([
        { inbox: "DISCONNECTED" },
      ]);
      expect(await mail.domains(agent, { queue: "registration", q: "lost" })).toEqual([]);
    } finally {
      await prisma.user.delete({ where: { id: other.id } });
    }
  });
  it("refreshes canonical renewal settings with a read, retaining a live inbox and rejecting a different domain", async () => {
    const { id } = await request();
    const expiry = new Date(Date.now() + 15 * 86400_000);
    await prisma.salesDomain.update({
      where: { id },
      data: {
        state: "connected",
        registrationStatus: "succeeded",
        maxCents: 857,
        registeredUntil: expiry,
        autoRenew: false,
      },
    });
    let mismatch = true;
    provider = async (name) => {
      if (name !== "GET registrations/" + domain) throw Error("unexpected request");
      return Response.json({
        success: true,
        result: {
          ...registration(),
          created_at: new Date(Date.now() - 365 * 86400_000).toISOString(),
          domain_name: mismatch ? "other.test" : domain,
          auto_renew: true,
        },
      });
    };
    await expect(mail.checkRegistration(agent, id)).rejects.toMatchObject({ status: 403 });
    await expect(mail.checkRegistration(admin, id)).rejects.toThrow(/registration/);
    expect((await mail.domains(admin, { queue: "renewal" }))[0]).toMatchObject({
      registeredUntil: expiry,
      state: "connected",
    });
    await expect(mail.checkRegistration(admin, id)).rejects.toMatchObject({ status: 429 });
    await checkNow(id);
    mismatch = false;
    await expect(mail.checkRegistration(admin, id)).resolves.toMatchObject({
      state: "connected",
      registrationStatus: "succeeded",
    });
    expect(await mail.domains(admin, { queue: "renewal" })).toHaveLength(0);
    expect((await mail.domains(agent))[0]).toMatchObject({ autoRenew: true, state: "connected" });
    expect(events).toEqual(Array(2).fill("GET registrations/" + domain));
  });
  it("pages tied requests once and filters on literal address text", async () => {
    const rows = Array.from({ length: 125 }, (_, i) => ({
      userId: owner,
      domain,
      address: (i === 0 ? "team_a" : "teama" + i) + "@" + domain,
      requestedBy: admin.actor,
      createdAt: new Date(0),
    }));
    await prisma.salesDomain.createMany({ data: rows });
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await mail.mailboxPage(agent, { cursor });
      ids.push(...page.domains.map((r) => r.id));
      cursor = page.next ?? undefined;
    } while (cursor);
    expect(ids).toHaveLength(125);
    expect(new Set(ids).size).toBe(125);
    expect(await mail.domains(agent, { q: "_" })).toHaveLength(1);
    await expect(mail.domains(agent, { cursor: randomUUID() })).rejects.toThrow();
    await block();
    await expect(mail.domains(agent)).rejects.toMatchObject({ status: 403 });
    await expect(request()).rejects.toMatchObject({ status: 403 });
  });
});
