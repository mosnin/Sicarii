import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import type { PrismaClient } from "@/generated/prisma/client";
import { beforeEach, describe, expect, it } from "vitest";

import { sealSecret, secretAad, signWebhook, type ConsumerConfig } from "@/lib/admetos/bus";
import { principalFor } from "@/lib/admetos/bearer";
import { receiveDelivery } from "@/lib/admetos/inbound";
import { CONSUMED_EVENT_TYPES } from "@/lib/admetos/intake";
import {
  ACCOUNTS_AGENT_REVOKED,
  ACCOUNTS_INSTALLATION_REMOVED,
  ACCOUNTS_MEMBER_REMOVED,
  ACCOUNTS_MEMBER_ROLE_CHANGED,
  ACCOUNTS_ORGANIZATION_DELETED,
  ACCOUNTS_PERSON_ERASED,
  FORMER_MEMBER,
  GOVERN_AGENT_DELETED,
  GOVERN_AGENT_STATUS_CHANGED,
  readMemberAction,
} from "@/lib/admetos/members";
import { MEMBERSHIP_STALE, prismaAdmetosStore } from "@/lib/admetos/store";

/**
 * Accounts' member events ending or changing a person's access to the
 * workspace mapped to the org: through the same verification the webhook
 * route runs (receiveDelivery), against an in-memory database.
 */

const CFG: ConsumerConfig = {
  eventsUrl: "https://events.admetos.test",
  issuer: "https://accounts.admetos.test",
  clientId: "scalar-web",
  clientSecret: "placeholder-client-secret",
  secretKey: Buffer.alloc(32, 7),
};
const ORG_A = "org_acme12345";
const ORG_B = "org_initech99";
const WS_A = "ws-acme";
const WS_B = "ws-initech";
const SECRET_A = "whsec_placeholder_a";
const SECRET_B = "whsec_placeholder_b";
const ADA = "user-ada";
const GRACE = "user-grace";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

const UNIQUE: Record<string, string[][]> = {
  admetosInboundEvent: [["orgId", "eventId"]],
  teamMember: [["workspaceId", "userId"]],
  admetosAgentBlock: [["workspaceId", "agentId"]],
  admetosMembershipMark: [["issuer", "orgId", "subject"]],
};

function matches(row: Row, where: Row = {}): boolean {
  for (const [k, cond] of Object.entries(where)) {
    if (cond && typeof cond === "object" && !(cond instanceof Date) && !Array.isArray(cond)) {
      if ("in" in cond) {
        if (!(cond.in as unknown[]).includes(row[k])) return false;
        continue;
      }
      if ("gte" in cond) {
        if (row[k] == null || !(row[k] >= cond.gte)) return false;
        continue;
      }
      if ("lt" in cond) {
        if (row[k] == null || !(row[k] < cond.lt)) return false;
        continue;
      }
      // compound unique key, e.g. orgId_eventId: { orgId, eventId }
      if (!matches(row, cond)) return false;
      continue;
    }
    if ((row[k] ?? null) !== cond) return false;
  }
  return true;
}

function pick(row: Row, select?: Row): Row {
  if (!select) return { ...row };
  return Object.fromEntries(Object.keys(select).map((k) => [k, row[k] ?? null]));
}

class FakeDb {
  t: Record<string, Row[]> = {
    admetosSubscription: [],
    admetosWorkspace: [],
    admetosIdentity: [],
    admetosInboundEvent: [],
    admetosSession: [],
    teamMember: [],
    oauthGrant: [],
    oauthToken: [],
    oauthAuthCode: [],
    user: [],
    activity: [],
    apiKey: [],
    conversation: [],
    message: [],
    memoryChunk: [],
    admetosAgentBlock: [],
    admetosMembershipMark: [],
  };

  private model(name: string) {
    const rows = () => this.t[name]!;
    return {
      findUnique: async ({ where, select }: Row) => {
        const r = rows().find((x) => matches(x, where));
        return r ? pick(r, select) : null;
      },
      findFirst: async ({ where, select }: Row) => {
        const r = rows().find((x) => matches(x, where));
        return r ? pick(r, select) : null;
      },
      findMany: async ({ where, select }: Row = {}) => rows().filter((x) => matches(x, where)).map((r) => pick(r, select)),
      create: async ({ data }: Row) => {
        const row = { id: randomUUID(), createdAt: new Date(), ...data };
        const clash = (UNIQUE[name] ?? []).some((keys) => rows().some((r) => keys.every((k) => r[k] === row[k])));
        if (clash) throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
        rows().push(row);
        return { ...row };
      },
      update: async ({ where, data }: Row) => {
        const r = rows().find((x) => matches(x, where));
        if (!r) throw Object.assign(new Error("not found"), { code: "P2025" });
        Object.assign(r, data);
        return { ...r };
      },
      upsert: async ({ where, update, create }: Row) => {
        const r = rows().find((x) => matches(x, where));
        if (r) return Object.assign(r, update);
        const row = { id: randomUUID(), createdAt: new Date(), ...create };
        rows().push(row);
        return { ...row };
      },
      updateMany: async ({ where, data }: Row) => {
        const hit = rows().filter((x) => matches(x, where));
        for (const r of hit) Object.assign(r, data);
        return { count: hit.length };
      },
      deleteMany: async ({ where }: Row) => {
        const before = rows().length;
        this.t[name] = rows().filter((x) => !matches(x, where));
        return { count: before - this.t[name]!.length };
      },
    };
  }

  get admetosSubscription() { return this.model("admetosSubscription"); }
  get admetosWorkspace() { return this.model("admetosWorkspace"); }
  get admetosIdentity() { return this.model("admetosIdentity"); }
  get admetosInboundEvent() { return this.model("admetosInboundEvent"); }
  get admetosSession() { return this.model("admetosSession"); }
  get teamMember() { return this.model("teamMember"); }
  get oauthGrant() { return this.model("oauthGrant"); }
  get oauthToken() { return this.model("oauthToken"); }
  get oauthAuthCode() { return this.model("oauthAuthCode"); }
  get user() { return this.model("user"); }
  get activity() { return this.model("activity"); }
  get apiKey() { return this.model("apiKey"); }
  get conversation() { return this.model("conversation"); }
  get message() { return this.model("message"); }
  get memoryChunk() { return this.model("memoryChunk"); }
  get admetosAgentBlock() { return this.model("admetosAgentBlock"); }
  get admetosMembershipMark() { return this.model("admetosMembershipMark"); }

  // Real workspace locks and the atomic task/receipt update run in sales-fleet.
  async $executeRaw() { return 0; }

  async $transaction<T>(fn: (tx: this) => Promise<T>): Promise<T> {
    const snapshot = structuredClone(this.t);
    try {
      return await fn(this);
    } catch (e) {
      this.t = snapshot;
      throw e;
    }
  }

  get client(): PrismaClient {
    return this as unknown as PrismaClient;
  }
}

let db: FakeDb;

function subscribe(orgId: string, secret: string) {
  for (const filter of CONSUMED_EVENT_TYPES) {
    const subscriptionId = "sub_" + orgId + "_" + filter;
    db.t.admetosSubscription!.push({
      orgId,
      subscriptionId,
      filter,
      endpoint: "https://www.tryscalar.xyz/api/webhooks/admetos",
      sealedSecret: sealSecret(CFG.secretKey, secret + filter, secretAad(orgId, subscriptionId)),
    });
  }
}

/** Ada and Grace are both in Acme's workspace; Ada is also in Initech's. */
beforeEach(() => {
  db = new FakeDb();
  subscribe(ORG_A, SECRET_A);
  subscribe(ORG_B, SECRET_B);
  db.t.admetosWorkspace!.push(
    { issuer: CFG.issuer, orgId: ORG_A, workspaceId: WS_A, endedAt: null },
    { issuer: CFG.issuer, orgId: ORG_B, workspaceId: WS_B, endedAt: null },
  );
  db.t.admetosIdentity!.push(
    { issuer: CFG.issuer, subject: "adm_ada", userId: ADA, email: "ada@acme.example", erasedAt: null },
    { issuer: CFG.issuer, subject: "adm_grace", userId: GRACE, email: "grace@acme.example", erasedAt: null },
  );
  // Ada's chats with the agent in her personal account and in Acme's, and what it remembered.
  db.t.conversation!.push({ id: "conv-ada", userId: ADA }, { id: "conv-ws-a", userId: WS_A });
  db.t.message!.push({ id: "msg-ada", conversationId: "conv-ada", content: "Ada here" }, { id: "msg-ws-a", conversationId: "conv-ws-a", content: "Team" });
  db.t.memoryChunk!.push({ id: "mem-ada", userId: ADA, kind: "message" }, { id: "mem-ws-a", userId: WS_A, kind: "message" });
  db.t.user!.push(
    { id: ADA, accountType: "user", firstName: "Ada", lastName: "Lovelace", imageUrl: "https://img.example/ada.png", email: "ada@acme.example" },
    { id: GRACE, accountType: "user", firstName: "Grace", lastName: "Hopper", imageUrl: null, email: "grace@acme.example" },
  );
  for (const [tenant, actorId, actorLabel] of [
    [WS_A, ADA, "Ada Lovelace"],
    [WS_A, GRACE, "Grace Hopper"],
    [WS_B, ADA, "Ada Lovelace"],
  ] as const) {
    db.t.activity!.push({ id: `a-${tenant}-${actorId}`, userId: tenant, actorId, actorLabel, kind: "note", body: "Called them" });
  }
  // Ada's personal account: an API key, and a grant she gave a client on it.
  db.t.apiKey!.push({ id: "k-ada", userId: ADA, revokedAt: null }, { id: "k-ws-a", userId: WS_A, createdById: ADA, revokedAt: null });
  db.t.oauthGrant!.push({ id: "g-personal-ada", userId: ADA, accountId: ADA, revokedAt: null, revokedReason: null });
  for (const [workspaceId, userId, role] of [
    [WS_A, ADA, "admin"],
    [WS_A, GRACE, "member"],
    [WS_B, ADA, "admin"],
  ] as const) {
    db.t.teamMember!.push({ id: randomUUID(), workspaceId, userId, role });
    db.t.admetosSession!.push({ id: `s-${workspaceId}-${userId}`, issuer: CFG.issuer, userId, workspaceId, revokedAt: null });
    const grantId = `g-${workspaceId}-${userId}`;
    db.t.oauthGrant!.push({ id: grantId, userId, accountId: workspaceId, revokedAt: null, revokedReason: null });
    db.t.oauthToken!.push({ id: `t-${grantId}`, grantId, revokedAt: null });
    db.t.oauthAuthCode!.push({ id: `c-${grantId}`, grantId, consumedAt: null });
  }
});

function envelope(type: string, orgid: string, data: Row, id = randomUUID(), subjectseq?: number): string {
  return JSON.stringify({
    ...(subjectseq ? { subjectseq } : {}),
    specversion: "1.0",
    id,
    type,
    source: "adm://accounts",
    orgid,
    subject: `urn:admetos:accounts:person:${String(data.userId)}`,
    actortype: "system",
    actorid: "accounts",
    time: "2026-12-07T12:00:00.000Z",
    data,
  });
}

const removed = (orgid: string, userId: string, org = orgid) =>
  envelope(ACCOUNTS_MEMBER_REMOVED, orgid, { org, memberId: "mem_1", userId, role: "admin", reason: "removed", by: "adm_owner" });

const deliver = (raw: string, secret: string, header?: string) => receiveDelivery(db.client, CFG, raw, header ?? signWebhook(secret + JSON.parse(raw).type, raw));

const member = (workspaceId: string, userId: string) => db.t.teamMember!.find((m) => m.workspaceId === workspaceId && m.userId === userId);
const session = (workspaceId: string, userId: string) => db.t.admetosSession!.find((s) => s.id === `s-${workspaceId}-${userId}`)!;
const grant = (workspaceId: string, userId: string) => db.t.oauthGrant!.find((g) => g.id === `g-${workspaceId}-${userId}`)!;
const token = (workspaceId: string, userId: string) => db.t.oauthToken!.find((t) => t.grantId === `g-${workspaceId}-${userId}`)!;

describe("member.removed", () => {
  it("a signed delivery removes the person's access to the mapped workspace, and records what it changed", async () => {
    const res = await deliver(removed(ORG_A, "adm_ada"), SECRET_A);
    expect(res).toEqual({ status: 200, result: "applied" });

    expect(member(WS_A, ADA)).toBeUndefined();
    expect(session(WS_A, ADA).revokedAt).toBeInstanceOf(Date);
    expect(grant(WS_A, ADA)).toMatchObject({ revokedAt: expect.any(Date), revokedReason: "admetos_member_removed" });
    expect(token(WS_A, ADA).revokedAt).toBeInstanceOf(Date);
    expect(db.t.oauthAuthCode!.find((c) => c.grantId === `g-${WS_A}-${ADA}`)!.consumedAt).toBeInstanceOf(Date);

    // Grace in the same workspace, and Ada's own access to another workspace, stay.
    expect(member(WS_A, GRACE)).toBeTruthy();
    expect(session(WS_A, GRACE).revokedAt).toBeNull();
    expect(member(WS_B, ADA)).toBeTruthy();
    expect(session(WS_B, ADA).revokedAt).toBeNull();
    expect(grant(WS_B, ADA).revokedAt).toBeNull();

    expect(db.t.admetosInboundEvent).toEqual([
      expect.objectContaining({
        orgId: ORG_A,
        type: ACCOUNTS_MEMBER_REMOVED,
        outcome: { applied: true, workspaceId: WS_A, userId: ADA, reason: "removed", membership: true, sessions: 1, grants: 1 },
      }),
    ]);
  });

  it("a replay is a no-op, even after the person signed back in", async () => {
    const raw = removed(ORG_A, "adm_ada");
    await deliver(raw, SECRET_A);
    // Re-invited and signed in again at Admetos: a new membership and session.
    db.t.teamMember!.push({ id: randomUUID(), workspaceId: WS_A, userId: ADA, role: "member" });
    db.t.admetosSession!.push({ id: "s-again", issuer: CFG.issuer, userId: ADA, workspaceId: WS_A, revokedAt: null });

    expect(await deliver(raw, SECRET_A)).toEqual({ status: 200, result: "duplicate" });
    expect(member(WS_A, ADA)).toBeTruthy();
    expect(db.t.admetosSession!.find((s) => s.id === "s-again")!.revokedAt).toBeNull();
    expect(db.t.admetosInboundEvent).toHaveLength(1);
  });

  it("a valid signature for another event filter cannot remove a member", async () => {
    const raw = removed(ORG_A, "adm_ada");
    expect(await deliver(raw, SECRET_A, signWebhook(SECRET_A + ACCOUNTS_MEMBER_ROLE_CHANGED, raw))).toEqual({ status: 401 });
    expect(member(WS_A, ADA)).toBeDefined();
  });

  it("a wrong signature is 401 and changes nothing", async () => {
    const raw = removed(ORG_A, "adm_ada");
    const before = structuredClone(db.t);
    // Signed with another org's secret, signed over other bytes, unsigned, stale.
    expect(await deliver(raw, SECRET_B)).toEqual({ status: 401 });
    expect(await deliver(raw, SECRET_A, signWebhook(SECRET_A + ACCOUNTS_MEMBER_REMOVED, `${raw} `))).toEqual({ status: 401 });
    expect(await receiveDelivery(db.client, CFG, raw, null)).toEqual({ status: 401 });
    expect(await deliver(raw, SECRET_A, signWebhook(SECRET_A + ACCOUNTS_MEMBER_REMOVED, raw, Math.floor(Date.now() / 1000) - 3600))).toEqual({ status: 401 });
    expect(await deliver(removed("org_unknown", "adm_ada"), SECRET_A)).toEqual({ status: 401 });
    expect(db.t).toEqual(before);
  });

  it("another org's event touches nothing in this workspace", async () => {
    // Initech removes Ada: Acme's workspace keeps her.
    expect(await deliver(removed(ORG_B, "adm_ada"), SECRET_B)).toEqual({ status: 200, result: "applied" });
    expect(member(WS_B, ADA)).toBeUndefined();
    expect(member(WS_A, ADA)).toBeTruthy();
    expect(session(WS_A, ADA).revokedAt).toBeNull();
    expect(grant(WS_A, ADA).revokedAt).toBeNull();

    // A payload naming a different org than the envelope it is signed under is
    // acknowledged and applied to neither.
    const crossed = removed(ORG_B, "adm_grace", ORG_A);
    expect(await deliver(crossed, SECRET_B)).toEqual({ status: 200, result: "ignored" });
    expect(member(WS_A, GRACE)).toBeTruthy();
    expect(session(WS_A, GRACE).revokedAt).toBeNull();
  });

  it("someone who never signed in to Scalar is acknowledged and ignored", async () => {
    expect(await deliver(removed(ORG_A, "adm_stranger"), SECRET_A)).toEqual({ status: 200, result: "ignored" });
    expect(db.t.teamMember).toHaveLength(3);
    expect(db.t.admetosInboundEvent![0]!.outcome).toEqual({ applied: false, reason: "unknown_person" });
  });
});

describe("member.role_changed", () => {
  const changed = (userId: string, role: string, previousRole: string, subjectseq?: number) =>
    envelope(ACCOUNTS_MEMBER_ROLE_CHANGED, ORG_A, { org: ORG_A, memberId: "mem_1", userId, role, previousRole, by: "adm_owner" }, randomUUID(), subjectseq);

  it("sets the role a sign-in would set on an existing membership", async () => {
    expect(await deliver(changed("adm_ada", "member", "admin"), SECRET_A)).toEqual({ status: 200, result: "applied" });
    expect(member(WS_A, ADA)!.role).toBe("member");
    expect(await deliver(changed("adm_grace", "owner", "member"), SECRET_A)).toEqual({ status: 200, result: "applied" });
    expect(member(WS_A, GRACE)!.role).toBe("admin");
    // Initech's membership is a different org's business.
    expect(member(WS_B, ADA)!.role).toBe("admin");
  });

  it("never adds a membership", async () => {
    db.t.teamMember = db.t.teamMember!.filter((m) => !(m.workspaceId === WS_A && m.userId === GRACE));
    expect(await deliver(changed("adm_grace", "admin", "member"), SECRET_A)).toEqual({ status: 200, result: "ignored" });
    expect(member(WS_A, GRACE)).toBeUndefined();
  });

  it("a role change older than one already seen about the person is dropped, so a reordered pair cannot leave the wider role", async () => {
    // Accounts demoted Ada (2), then promoted her (3), then demoted her again (4); the bus delivers 2, 4, 3.
    expect(await deliver(changed("adm_ada", "member", "admin", 2), SECRET_A)).toEqual({ status: 200, result: "applied" });
    expect(await deliver(changed("adm_ada", "member", "admin", 4), SECRET_A)).toEqual({ status: 200, result: "applied" });
    expect(await deliver(changed("adm_ada", "admin", "member", 3), SECRET_A)).toEqual({ status: 200, result: "ignored" });
    expect(member(WS_A, ADA)!.role).toBe("member");
    expect(db.t.admetosInboundEvent!.at(-1)).toMatchObject({
      subject: "urn:admetos:accounts:person:adm_ada",
      subjectSeq: 3,
      outcome: { applied: false, reason: "stale", workspaceId: WS_A, userId: ADA },
    });
    // Another person's numbers are their own.
    expect(await deliver(changed("adm_grace", "admin", "member", 1), SECRET_A)).toEqual({ status: 200, result: "applied" });
    expect(member(WS_A, GRACE)!.role).toBe("admin");
    // Removal ends access whenever it arrives, even behind a later role change.
    expect(await deliver(envelope(ACCOUNTS_MEMBER_REMOVED, ORG_A, { org: ORG_A, memberId: "mem_1", userId: "adm_ada", role: "member", reason: "removed", by: "adm_owner" }, randomUUID(), 1), SECRET_A)).toEqual({ status: 200, result: "applied" });
    expect(member(WS_A, ADA)).toBeUndefined();
  });

  it("an unknown role is not applied", () => {
    const e = JSON.parse(changed("adm_ada", "superuser", "admin"));
    expect(readMemberAction({ id: e.id, type: e.type, orgid: e.orgid, data: e.data })).toBeNull();
  });
});

describe("membership versions", () => {
  const ORG_C = "org_globex777";
  const stamp = (version?: number) => (version === undefined ? {} : { membershipVersion: version });
  const changed = (role: string, version?: number) =>
    envelope(ACCOUNTS_MEMBER_ROLE_CHANGED, ORG_A, { org: ORG_A, memberId: "mem_1", userId: "adm_ada", role, previousRole: "admin", by: "adm_owner", ...stamp(version) });
  const removedAt = (orgid: string, userId: string, version?: number) =>
    envelope(ACCOUNTS_MEMBER_REMOVED, orgid, { org: orgid, memberId: "mem_1", userId, role: "member", reason: "removed", by: "adm_owner", ...stamp(version) });
  const signIn = (orgId: string, subject: string, email: string, version?: number) =>
    prismaAdmetosStore(db.client).signIn({
      issuer: CFG.issuer, subject, email, emailVerified: true, name: null, sid: null, expiresAt: new Date(Date.now() + 3_600_000),
      org: { id: orgId, slug: "acme", name: "Acme", role: "member", ...stamp(version) },
    });
  const refusal = (p: Promise<unknown>) => p.then(() => "signed in", (e: { reason?: string }) => e.reason);
  const mark = (orgId: string, subject: string) => db.t.admetosMembershipMark!.find((m) => m.orgId === orgId && m.subject === subject)?.version;

  beforeEach(() => {
    db.t.user!.push({ id: WS_A, accountType: "workspace", email: "", workspaceName: "Acme" });
  });

  it("role changes delivered out of order leave the newer role, and an unstamped one after a stamped one is ignored", async () => {
    expect(await deliver(changed("member", 3), SECRET_A)).toEqual({ status: 200, result: "applied" });
    expect(await deliver(changed("owner", 2), SECRET_A)).toEqual({ status: 200, result: "ignored" });
    expect(await deliver(changed("member", 3), SECRET_A)).toEqual({ status: 200, result: "applied" });
    expect(await deliver(changed("owner", 2), SECRET_A)).toEqual({ status: 200, result: "ignored" });
    expect(await deliver(changed("owner"), SECRET_A)).toEqual({ status: 200, result: "ignored" });
    expect(member(WS_A, ADA)!.role).toBe("member");
    expect(mark(ORG_A, "adm_ada")).toBe(3);
  });

  it("a sign-in with a token minted before a removal does not put the person back", async () => {
    expect(await deliver(removedAt(ORG_A, "adm_ada", 5), SECRET_A)).toEqual({ status: 200, result: "applied" });
    expect(await refusal(signIn(ORG_A, "adm_ada", "ada@acme.example", 4))).toBe(MEMBERSHIP_STALE);
    expect(await refusal(signIn(ORG_A, "adm_ada", "ada@acme.example"))).toBe(MEMBERSHIP_STALE);
    expect(member(WS_A, ADA)).toBeUndefined();
    // Added back in Accounts: the newer token re-adds her.
    expect(await refusal(signIn(ORG_A, "adm_ada", "ada@acme.example", 6))).toBe("signed in");
    expect(member(WS_A, ADA)!.role).toBe("member");
    expect(mark(ORG_A, "adm_ada")).toBe(6);
  });

  it("a removal that arrives before the workspace exists still outranks an older token", async () => {
    subscribe(ORG_C, "whsec_placeholder_c");
    expect(await deliver(removedAt(ORG_C, "adm_carol", 5), "whsec_placeholder_c")).toEqual({ status: 200, result: "ignored" });
    expect(mark(ORG_C, "adm_carol")).toBe(5);
    expect(await refusal(signIn(ORG_C, "adm_carol", "carol@globex.example", 4))).toBe(MEMBERSHIP_STALE);
    expect(db.t.admetosWorkspace!.some((w) => w.orgId === ORG_C)).toBe(false);
    expect(await refusal(signIn(ORG_C, "adm_carol", "carol@globex.example", 5))).toBe("signed in");
    expect(db.t.admetosWorkspace!.some((w) => w.orgId === ORG_C)).toBe(true);
  });

  it("an erasure applies whatever its version", async () => {
    expect(await deliver(removedAt(ORG_A, "adm_ada", 5), SECRET_A)).toEqual({ status: 200, result: "applied" });
    const erased = envelope(ACCOUNTS_PERSON_ERASED, ORG_A, { org: ORG_A, userId: "adm_ada", membershipVersion: 3 });
    expect(await deliver(erased, SECRET_A)).toEqual({ status: 200, result: "applied" });
    expect(db.t.admetosIdentity!.find((i) => i.subject === "adm_ada")!.erasedAt).toBeInstanceOf(Date);
    expect(mark(ORG_A, "adm_ada")).toBe(5);
  });

  it("a person token older than the applied membership is refused, and a token never moves the mark", async () => {
    expect(await deliver(changed("member", 5), SECRET_A)).toEqual({ status: 200, result: "applied" });
    const as = async (version?: number) => {
      const out = await principalFor(db.client, CFG.issuer, { kind: "person", subject: "adm_ada", org: { id: ORG_A, slug: "acme", name: "Acme", role: "member", ...stamp(version) }, scopes: ["context:read"] });
      return out.ok ? "ok" : out.reason;
    };
    expect(await as(4)).toBe("stale_membership");
    expect(await as()).toBe("stale_membership");
    expect(await as(5)).toBe("ok");
    expect(await as(6)).toBe("ok");
    expect(mark(ORG_A, "adm_ada")).toBe(5);
  });
});

describe("the manifest", () => {
  it("declares exactly the event types Scalar subscribes to, at the webhook route", () => {
    const manifest = JSON.parse(readFileSync(path.join(__dirname, "../public/.well-known/admetos-app.json"), "utf8"));
    const subs = manifest.events.subscribes as { filter: string; endpoint: string }[];
    expect(subs.map((s) => s.filter)).toEqual([...CONSUMED_EVENT_TYPES]);
    expect(new Set(subs.map((s) => s.endpoint))).toEqual(new Set(["https://www.tryscalar.xyz/api/webhooks/admetos"]));
  });
});

describe("person.erased", () => {
  const erased = (orgid: string, userId: string) =>
    envelope(ACCOUNTS_PERSON_ERASED, orgid, { org: orgid, userId, by: userId });
  const activity = (tenant: string, actorId: string) => db.t.activity!.find((a) => a.id === `a-${tenant}-${actorId}`)!;

  it("a signed delivery removes the person's membership in that org and anonymises their profile", async () => {
    await deliver(removed(ORG_A, "adm_ada"), SECRET_A);
    expect(await deliver(erased(ORG_A, "adm_ada"), SECRET_A)).toEqual({ status: 200, result: "applied" });

    expect(member(WS_A, ADA)).toBeUndefined();
    expect(db.t.user!.find((u) => u.id === ADA)).toMatchObject({ firstName: FORMER_MEMBER, lastName: null, imageUrl: null, email: "" });
    expect(db.t.admetosIdentity!.find((i) => i.subject === "adm_ada")).toMatchObject({ userId: ADA, email: "", erasedAt: expect.any(Date) });
    // Her personal account's chats and agent memory go; the workspace's stay the workspace's.
    expect(db.t.conversation!.map((c) => c.id)).toEqual(["conv-ws-a"]);
    expect(db.t.message!.map((m) => m.id)).toEqual(["msg-ws-a"]);
    expect(db.t.memoryChunk!.map((m) => m.id)).toEqual(["mem-ws-a"]);
    expect(activity(WS_A, ADA).actorLabel).toBe(FORMER_MEMBER);
    // Her personal account's credentials go; the workspace's key she minted stays the workspace's.
    expect(db.t.apiKey!.find((k) => k.id === "k-ada")!.revokedAt).toBeInstanceOf(Date);
    expect(db.t.apiKey!.find((k) => k.id === "k-ws-a")!.revokedAt).toBeNull();
    expect(db.t.oauthGrant!.find((g) => g.id === "g-personal-ada")!.revokedAt).toBeInstanceOf(Date);

    // Initech is left to its own events; Grace is untouched.
    expect(member(WS_B, ADA)).toBeTruthy();
    expect(session(WS_B, ADA).revokedAt).toBeNull();
    expect(activity(WS_B, ADA).actorLabel).toBe("Ada Lovelace");
    expect(activity(WS_A, GRACE).actorLabel).toBe("Grace Hopper");
    expect(db.t.user!.find((u) => u.id === GRACE)!.email).toBe("grace@acme.example");
  });

  it("a replay is a no-op", async () => {
    const raw = erased(ORG_A, "adm_ada");
    await deliver(raw, SECRET_A);
    db.t.activity!.push({ id: "a-later", userId: WS_A, actorId: ADA, actorLabel: "Ada Lovelace", kind: "note", body: "x" });
    expect(await deliver(raw, SECRET_A)).toEqual({ status: 200, result: "duplicate" });
    expect(db.t.activity!.find((a) => a.id === "a-later")!.actorLabel).toBe("Ada Lovelace");
    expect(db.t.admetosInboundEvent).toHaveLength(1);
  });

  it("another org's person.erased touches nothing in this workspace", async () => {
    expect(await deliver(erased(ORG_B, "adm_ada"), SECRET_B)).toEqual({ status: 200, result: "applied" });
    expect(member(WS_B, ADA)).toBeUndefined();
    expect(member(WS_A, ADA)).toBeTruthy();
    expect(session(WS_A, ADA).revokedAt).toBeNull();
    expect(grant(WS_A, ADA).revokedAt).toBeNull();
    expect(activity(WS_A, ADA).actorLabel).toBe("Ada Lovelace");
  });

  it("arriving before member.removed still ends access, and the late removal changes nothing more", async () => {
    expect(await deliver(erased(ORG_A, "adm_ada"), SECRET_A)).toEqual({ status: 200, result: "applied" });
    expect(member(WS_A, ADA)).toBeUndefined();
    expect(session(WS_A, ADA).revokedAt).toBeInstanceOf(Date);
    expect(grant(WS_A, ADA).revokedAt).toBeInstanceOf(Date);
    expect(token(WS_A, ADA).revokedAt).toBeInstanceOf(Date);
    expect(await deliver(removed(ORG_A, "adm_ada"), SECRET_A)).toEqual({ status: 200, result: "applied" });
    expect(db.t.admetosInboundEvent!.at(-1)!.outcome).toMatchObject({ membership: false, sessions: 0, grants: 0 });
  });
});

const lifecycle = (type: string, orgid: string, data: Row, source = "adm://accounts") =>
  JSON.stringify({
    specversion: "1.0",
    id: randomUUID(),
    type,
    source,
    orgid,
    subject: `urn:admetos:accounts:organization:${orgid}`,
    actortype: "system",
    actorid: "accounts",
    time: "2026-12-07T12:00:00.000Z",
    data: { org: orgid, by: "adm_owner", ...data },
  });
const AGENT = "agt_scout_12345";
const govern = (type: string, data: Row) =>
  JSON.stringify({
    specversion: "1.0",
    id: randomUUID(),
    type,
    source: "adm://govern",
    orgid: ORG_A,
    subject: `urn:admetos:govern:agent:${AGENT}`,
    actortype: "system",
    actorid: "govern",
    time: "2026-12-07T12:00:00.000Z",
    data: { agentId: AGENT, ...data },
  });
const workspace = (workspaceId: string) => db.t.admetosWorkspace!.find((w) => w.workspaceId === workspaceId)!;
const block = () => db.t.admetosAgentBlock!.find((b) => b.workspaceId === WS_A && b.agentId === AGENT);

describe("installation.removed and organization.deleted", () => {
  it("an uninstall ends every Admetos session and bearer token in the workspace, and keeps its members and records", async () => {
    expect(await deliver(lifecycle(ACCOUNTS_INSTALLATION_REMOVED, ORG_A, { appId: "operate", installationId: "ins_1" }), SECRET_A)).toEqual({ status: 200, result: "ignored" });
    expect(workspace(WS_A).endedAt).toBeNull();
    expect(await deliver(lifecycle(ACCOUNTS_INSTALLATION_REMOVED, ORG_A, { appId: "scalar", installationId: "ins_1" }), SECRET_A)).toEqual({ status: 200, result: "applied" });
    expect(workspace(WS_A).endedAt).toBeInstanceOf(Date);
    expect(session(WS_A, ADA).revokedAt).toBeInstanceOf(Date);
    expect(session(WS_A, GRACE).revokedAt).toBeInstanceOf(Date);
    expect(member(WS_A, ADA)).toBeTruthy();
    expect(grant(WS_A, ADA).revokedAt).toBeNull();
    // Initech is untouched.
    expect(workspace(WS_B).endedAt).toBeNull();
    expect(session(WS_B, ADA).revokedAt).toBeNull();
  });

  it("a deleted org also loses its memberships and the grants they approved for the workspace", async () => {
    expect(await deliver(lifecycle(ACCOUNTS_ORGANIZATION_DELETED, ORG_A, {}), SECRET_A)).toEqual({ status: 200, result: "applied" });
    expect(workspace(WS_A).endedAt).toBeInstanceOf(Date);
    expect(member(WS_A, ADA)).toBeUndefined();
    expect(member(WS_A, GRACE)).toBeUndefined();
    expect(grant(WS_A, GRACE)).toMatchObject({ revokedAt: expect.any(Date), revokedReason: "admetos_organization_deleted" });
    expect(token(WS_A, ADA).revokedAt).toBeInstanceOf(Date);
    expect(db.t.activity!.find((a) => a.id === `a-${WS_A}-${ADA}`)!.actorLabel).toBe("Ada Lovelace");
    expect(member(WS_B, ADA)).toBeTruthy();
    expect(grant(WS_B, ADA).revokedAt).toBeNull();
    expect(db.t.admetosInboundEvent!.at(-1)!.outcome).toEqual({ applied: true, workspaceId: WS_A, reason: "organization_deleted", sessions: 2, memberships: 2, grants: 2 });
  });

  it("a payload naming another org, or from another source, is ignored", async () => {
    expect(await deliver(lifecycle(ACCOUNTS_ORGANIZATION_DELETED, ORG_A, { org: ORG_B }), SECRET_A)).toEqual({ status: 200, result: "ignored" });
    expect(await deliver(lifecycle(ACCOUNTS_ORGANIZATION_DELETED, ORG_A, {}, "adm://govern"), SECRET_A)).toEqual({ status: 200, result: "ignored" });
    expect(member(WS_A, ADA)).toBeTruthy();
    expect(workspace(WS_A).endedAt).toBeNull();
  });
});

describe("agents revoked, stopped or deleted", () => {
  it("ignores stale and unsequenced resumptions after a numbered stop", async () => {
    const status = (state: string, subjectseq?: number) => JSON.stringify({
      ...JSON.parse(govern(GOVERN_AGENT_STATUS_CHANGED, { status: state })), subjectseq,
    });
    expect(await deliver(status("paused", 5), SECRET_A)).toEqual({ status: 200, result: "applied" });
    expect(await deliver(status("active", 3), SECRET_A)).toEqual({ status: 200, result: "ignored" });
    expect(await deliver(status("active"), SECRET_A)).toEqual({ status: 200, result: "ignored" });
    expect(block()).toMatchObject({ reason: "govern_status" });
    expect(await deliver(status("active", 6), SECRET_A)).toEqual({ status: 200, result: "applied" });
    expect(block()).toBeUndefined();
  });

  it("agent.revoked blocks the agent in the workspace, and nothing from Govern lifts it", async () => {
    expect(await deliver(lifecycle(ACCOUNTS_AGENT_REVOKED, ORG_A, { agentId: "scout" }), SECRET_A)).toEqual({ status: 200, result: "ignored" });
    expect(await deliver(lifecycle(ACCOUNTS_AGENT_REVOKED, ORG_A, { agentId: AGENT }), SECRET_A)).toEqual({ status: 200, result: "applied" });
    expect(block()).toMatchObject({ reason: "revoked" });
    expect(await deliver(govern(GOVERN_AGENT_STATUS_CHANGED, { status: "active" }), SECRET_A)).toEqual({ status: 200, result: "ignored" });
    expect(await deliver(govern(GOVERN_AGENT_STATUS_CHANGED, { status: "paused" }), SECRET_A)).toEqual({ status: 200, result: "ignored" });
    expect(block()).toMatchObject({ reason: "revoked" });
  });

  it("Govern stopping an agent blocks it until Govern reports it active again; deleting it blocks it for good", async () => {
    expect(await deliver(govern(GOVERN_AGENT_STATUS_CHANGED, { agentId: "did:web:agents.example:scout", status: "paused" }), SECRET_A)).toEqual({ status: 200, result: "ignored" });
    expect(block()).toBeUndefined();
    expect(await deliver(govern(GOVERN_AGENT_STATUS_CHANGED, { status: "paused" }), SECRET_A)).toEqual({ status: 200, result: "applied" });
    expect(block()).toMatchObject({ reason: "govern_status" });
    expect(await deliver(govern(GOVERN_AGENT_STATUS_CHANGED, { status: "active" }), SECRET_A)).toEqual({ status: 200, result: "applied" });
    expect(block()).toBeUndefined();
    expect(await deliver(govern(GOVERN_AGENT_STATUS_CHANGED, { status: "suspended" }), SECRET_A)).toEqual({ status: 200, result: "applied" });
    expect(await deliver(govern(GOVERN_AGENT_DELETED, {}), SECRET_A)).toEqual({ status: 200, result: "applied" });
    expect(block()).toMatchObject({ reason: "govern_deleted" });
    expect(await deliver(govern(GOVERN_AGENT_STATUS_CHANGED, { status: "active" }), SECRET_A)).toEqual({ status: 200, result: "ignored" });
    expect(block()).toMatchObject({ reason: "govern_deleted" });
    // Only Acme's workspace.
    expect(db.t.admetosAgentBlock).toHaveLength(1);
  });

  it("an agent event from anyone but Govern is not applied", () => {
    const e = JSON.parse(govern(GOVERN_AGENT_DELETED, {}));
    expect(readMemberAction({ ...e, source: "adm://podium" })).toBeNull();
    expect(readMemberAction({ ...e, source: "adm://govern/eu" })).toEqual({ kind: "agent_stopped", agentId: AGENT, block: "govern_deleted" });
  });
});
