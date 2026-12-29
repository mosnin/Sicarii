import { randomUUID } from "node:crypto";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  getKnowledgeSnapshot,
  saveKnowledgeSnapshot,
  writerKnowledge,
  verifyKnowledgeClaims,
} from "@/lib/knowledge-store";
import { emptyGuidance } from "@/lib/knowledge";
import { publish, revoke, approved } from "@/lib/sales/knowledge";

const local =
  process.env.SCALAR_LOCAL_FIXTURE === "1" &&
  /^postgresql:\/\/scalar@127\.0\.0\.1:554\d\d\/scalar_test$/.test(process.env.POSTGRES_PRISMA_URL ?? "");
const uuid = () => String(randomUUID());
const scope = (userId: string) => ({ userId, actor: "human:" + userId });
const statement = "The pilot includes ten accounts.";
const source = { statement, url: "https://docs.example.test/sales", days: 7 };
const put = (expectedRevision: number, buyer = "Architects") => ({
  key: uuid(),
  action: "save",
  expectedRevision,
  document: { ...emptyGuidance(), buyer },
});
describe.skipIf(!local)("Sales knowledge on isolated PostgreSQL", () => {
  let me: ReturnType<typeof scope>, them: ReturnType<typeof scope>;
  beforeEach(async () => {
    const issuer = "https://accounts.example.test";
    vi.stubEnv("ADMETOS_ISSUER", issuer);
    const ids = [uuid(), uuid()];
    [me, them] = ids.map(scope);
    await prisma.user.createMany({
      data: ids.map((id) => ({
        id,
        email: id + "@example.test",
        clerkId: "k-" + id,
        productContext: "Legacy " + id,
      })),
    });
    await prisma.admetosWorkspace.createMany({
      data: ids.map((workspaceId) => ({ workspaceId, issuer, orgId: "org_" + uuid().replaceAll("-", "") })),
    });
    await prisma.teamMember.createMany({
      data: ids.map((id) => ({ workspaceId: id, userId: id, role: "admin" })),
    });
  });
  afterEach(async () => {
    await prisma.user.deleteMany({ where: { id: { in: [me.userId, them.userId] } } });
    vi.unstubAllEnvs();
  });
  it("serializes contending writers, retries the winner and keeps legacy context separate", async () => {
    const inputs = Array.from({ length: 6 }, (_, i) => put(0, "Buyer " + i));
    const results = await Promise.allSettled(inputs.map((x) => saveKnowledgeSnapshot(me, x)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results) if (r.status === "rejected") expect(r.reason.status).toBe(409);
    const first = inputs[results.findIndex((r) => r.status === "fulfilled")];
    expect(await saveKnowledgeSnapshot(me, first)).toMatchObject({ revision: 1, replayed: true });
    await expect(saveKnowledgeSnapshot(me, { ...put(1), key: first.key })).rejects.toMatchObject({
      status: 409,
    });
    const snap = await getKnowledgeSnapshot(me);
    expect(snap.document).toMatchObject({
      buyer: first.document.buyer,
      legacyContext: "Legacy " + me.userId,
    });
    const version = await prisma.knowledgeRevision.findFirstOrThrow({ where: { userId: me.userId } });
    expect(version.actor).toBe(me.actor);
    expect(JSON.stringify(version.document)).not.toContain("Legacy");
    expect(await getKnowledgeSnapshot(them)).toMatchObject({
      revision: 0,
      document: { legacyContext: "Legacy " + them.userId },
    });
  });
  it("never discloses or changes a neighboring source, even by exact id", async () => {
    const q = { action: "publish", expectedRevision: 0, key: uuid(), source };
    const { sourceId } = await saveKnowledgeSnapshot(me, q);
    expect(await saveKnowledgeSnapshot(me, q)).toMatchObject({ sourceId, replayed: true });
    const claims = [{ sourceId, statement }];
    expect((await verifyKnowledgeClaims(me, { expectedRevision: 1, claims })).exact).toBe(true);
    expect((await verifyKnowledgeClaims(them, { expectedRevision: 0, claims })).exact).toBe(false);
    await expect(revoke(them, sourceId!)).rejects.toMatchObject({ status: 409 });
    await expect(getKnowledgeSnapshot(them, undefined, sourceId!)).rejects.toMatchObject({ status: 409 });
    expect(await writerKnowledge(me.userId, me.actor)).toContain(statement);
    expect(await writerKnowledge(them.userId, them.actor)).not.toContain(statement);
    await revoke(me, sourceId!);
    await expect(verifyKnowledgeClaims(me, { expectedRevision: 1, claims })).rejects.toMatchObject({
      status: 409,
    });
    expect((await verifyKnowledgeClaims(me, { expectedRevision: 2, claims })).exact).toBe(false);
    expect(await writerKnowledge(me.userId)).not.toContain(statement);
    expect((await getKnowledgeSnapshot(me)).history.map((h) => h.action)).toEqual(["revoke", "publish"]);
    expect(await approved(me)).toEqual([]);
  });
  it("checks actual review dates and blocks future, expired or unreviewed evidence", async () => {
    const { id } = await publish(me, source);
    expect(await approved(me)).toHaveLength(1);
    for (const data of [
      { createdAt: new Date(Date.now() + 100000) },
      { createdAt: new Date(0), expiresAt: new Date(1) },
      { expiresAt: new Date(Date.now() + 1000000), approvedBy: "internal:machine" },
    ]) {
      await prisma.salesSource.update({ where: { id: id! }, data });
      expect(await approved(me)).toHaveLength(0);
      expect(await writerKnowledge(me.userId)).not.toContain(statement);
    }
  });
  it("keeps read receipts and source pages scoped under ties and a withdrawal", async () => {
    const userId = me.userId;
    const sources = Array.from({ length: 33 }, (_, i) => ({
      id: uuid(),
      userId,
      url: source.url,
      statement: statement + i,
      approvedBy: me.actor,
      createdAt: new Date(100),
      expiresAt: new Date(Date.now() + 86400000),
    }));
    await prisma.salesSource.createMany({ data: sources });
    for (let i = 0; i < 12; i++) await saveKnowledgeSnapshot(me, put(i, "Buyer " + i));
    const first = await getKnowledgeSnapshot(me);
    expect(first.history).toHaveLength(10);
    expect(first.document.sources).toHaveLength(30);
    await revoke(me, first.nextSource!);
    const second = await getKnowledgeSnapshot(me, first.next!, first.nextSource!);
    expect(second.history.map((v) => v.revision)).toEqual([2, 1]);
    expect(second.document.sources).toHaveLength(3);
    expect(new Set([...first.document.sources, ...second.document.sources].map((v) => v.id)).size).toBe(33);
    expect(second.nextSource).toBe(null);
  });
  it("rechecks membership and administrator privileges, including retries and old quick actions", async () => {
    const input = put(0);
    await saveKnowledgeSnapshot(me, input);
    await prisma.teamMember.updateMany({ where: { workspaceId: me.userId }, data: { role: "member" } });
    expect((await getKnowledgeSnapshot(me)).revision).toBe(1);
    await expect(saveKnowledgeSnapshot(me, input)).rejects.toMatchObject({ status: 403 });
    await expect(publish(me, source)).rejects.toMatchObject({ status: 403 });
    await expect(publish({ ...me, actor: "internal:" + me.userId }, source)).rejects.toMatchObject({
      status: 403,
    });
    await prisma.teamMember.deleteMany({ where: { workspaceId: me.userId } });
    await expect(approved(me)).rejects.toMatchObject({ status: 403 });
    await expect(getKnowledgeSnapshot(me)).rejects.toMatchObject({ status: 403 });
    vi.stubEnv("ADMETOS_ISSUER", "https://another.example.test");
    await expect(getKnowledgeSnapshot(them)).rejects.toMatchObject({ status: 403 });
  });
});
