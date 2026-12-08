import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import type { PrismaClient } from "@/generated/prisma/client";
import { beforeEach, describe, expect, it } from "vitest";

import { sealSecret, secretAad, signWebhook, type ConsumerConfig } from "@/lib/admetos/bus";
import { receiveDelivery } from "@/lib/admetos/inbound";
import { CONSUMED_EVENT_TYPES } from "@/lib/admetos/intake";
import {
  ACCOUNTS_MEMBER_REMOVED,
  ACCOUNTS_MEMBER_ROLE_CHANGED,
  ACCOUNTS_PERSON_ERASED,
  FORMER_MEMBER,
  readMemberAction,
} from "@/lib/admetos/members";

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
  const subscriptionId = `sub_${orgId}`;
  db.t.admetosSubscription!.push({
    orgId,
    subscriptionId,
    filter: ACCOUNTS_MEMBER_REMOVED,
    endpoint: "https://tryscalar.xyz/api/webhooks/admetos",
    sealedSecret: sealSecret(CFG.secretKey, secret, secretAad(orgId, subscriptionId)),
  });
}

/** Ada and Grace are both in Acme's workspace; Ada is also in Initech's. */
beforeEach(() => {
  db = new FakeDb();
  subscribe(ORG_A, SECRET_A);
  subscribe(ORG_B, SECRET_B);
  db.t.admetosWorkspace!.push(
    { issuer: CFG.issuer, orgId: ORG_A, workspaceId: WS_A },
    { issuer: CFG.issuer, orgId: ORG_B, workspaceId: WS_B },
  );
  db.t.admetosIdentity!.push(
    { issuer: CFG.issuer, subject: "adm_ada", userId: ADA, email: "ada@acme.example" },
    { issuer: CFG.issuer, subject: "adm_grace", userId: GRACE, email: "grace@acme.example" },
  );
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

const deliver = (raw: string, secret: string, header?: string) => receiveDelivery(db.client, CFG, raw, header ?? signWebhook(secret, raw));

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

  it("a wrong signature is 401 and changes nothing", async () => {
    const raw = removed(ORG_A, "adm_ada");
    const before = structuredClone(db.t);
    // Signed with another org's secret, signed over other bytes, unsigned, stale.
    expect(await deliver(raw, SECRET_B)).toEqual({ status: 401 });
    expect(await deliver(raw, SECRET_A, signWebhook(SECRET_A, `${raw} `))).toEqual({ status: 401 });
    expect(await receiveDelivery(db.client, CFG, raw, null)).toEqual({ status: 401 });
    expect(await deliver(raw, SECRET_A, signWebhook(SECRET_A, raw, Math.floor(Date.now() / 1000) - 3600))).toEqual({ status: 401 });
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

describe("the manifest", () => {
  it("declares exactly the event types Scalar subscribes to, at the webhook route", () => {
    const manifest = JSON.parse(readFileSync(path.join(__dirname, "../public/.well-known/admetos-app.json"), "utf8"));
    const subs = manifest.events.subscribes as { filter: string; endpoint: string }[];
    expect(subs.map((s) => s.filter)).toEqual([...CONSUMED_EVENT_TYPES]);
    expect(new Set(subs.map((s) => s.endpoint))).toEqual(new Set(["https://tryscalar.xyz/api/webhooks/admetos"]));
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
    expect(db.t.user!.find((u) => u.id === ADA)).toMatchObject({ firstName: null, lastName: null, imageUrl: null, email: "" });
    expect(db.t.admetosIdentity!.find((i) => i.subject === "adm_ada")).toMatchObject({ userId: ADA, email: "" });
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
