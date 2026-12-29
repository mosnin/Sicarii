import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import type { Prisma, OutreachSettings } from "@/generated/prisma/client";
import { decideBatch, decideOne } from "@/lib/outreach/review-decisions";
import { compactOutbox, reviewItem, readQueue, listForReview } from "@/lib/outreach/review-queue";
import { autopilotApprovePending, setAutopilot } from "@/lib/outreach/outbox-operations";
import { claimRow, sendOne, sendDue } from "@/lib/outreach/sender";
import { attemptReservation } from "@/lib/outreach/reservation";
import { mirrorSent, reconcileSent } from "@/lib/outreach/send-history";
import { lockMembership, withdrawWork, withdrawAdmin } from "@/lib/sales/authority";
import { publish, revoke } from "@/lib/sales/knowledge";
import { reviewCampaignGrounding } from "@/lib/outreach/campaign-grounding";
import { createCampaign } from "@/lib/outreach/campaign-operations";
import { prepareGmail } from "@/lib/outreach/review-gmail";
import {
  createLead,
  processFormMail,
  draftLeadAnswer,
  updateLeadStatus,
  LEAD_DRAFTS_PER_DAY,
} from "@/lib/outreach/form-leads";
import { MaybeSentError } from "@/lib/outreach/providers/types";

const fixture = vi.hoisted(() => ({ deliver: vi.fn(), writer: vi.fn(), failProjection: false }));
vi.mock("@/lib/outreach/classify", async (orig) => ({
  ...(await orig<typeof import("@/lib/outreach/classify")>()),
  writeAnswer: fixture.writer,
}));
vi.mock("@/lib/outreach/providers", async (orig) => ({
  ...(await orig<typeof import("@/lib/outreach/providers")>()),
  providerFor: () => ({ send: fixture.deliver }),
}));
vi.mock("@/lib/outreach/events", async (orig) => {
  const actual = await orig<typeof import("@/lib/outreach/events")>();
  return {
    ...actual,
    queueEvent: async (...args: Parameters<typeof actual.queueEvent>) => {
      await actual.queueEvent(...args);
      if (fixture.failProjection) throw new Error("Fault after queuing delivery");
    },
  };
});

const issuer = "https://accounts.fixture.test";
const subject = "Production schedule";
const body = "Does Tuesday morning still fit the rollout?";
const toAddr = "kim@factory.test";
const data = () => ({ clerkId: randomUUID(), email: randomUUID() + "@fixture.test" });
const ctx = () => ({ userId, actorId });
const human = () => ({ userId, actor: "human:" + actorId });
const req = async (id: string, viewer = ctx()) => ({ id, ...(await reviewItem(viewer, id)).review });
const get = (id: string) => prisma.outboundEmail.findUniqueOrThrow({ where: { id } });
const draft = (fields: Partial<Prisma.OutboundEmailUncheckedCreateInput> = {}) =>
  prisma.outboundEmail.create({
    data: { userId, contactId, mailboxId, subject, body, toAddr, kind: "COLD", ...fields },
  });
async function approve(id: string) {
  const result = await decideBatch(ctx(), { reviews: [await req(id)] }, true);
  expect(result.skipped).toEqual([]);
  return get(id);
}
let userId: string,
  actorId: string,
  memberId: string,
  contactId: string,
  mailboxId: string,
  settings: OutreachSettings;

describe.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1")(
  "signed workspace sales mail on disposable PostgreSQL",
  () => {
    beforeEach(async () => {
      vi.stubEnv("ADMETOS_ISSUER", issuer);
      fixture.deliver.mockReset().mockResolvedValue({ providerMessageId: "fixture-delivery" });
      fixture.writer.mockReset().mockResolvedValue({ body, reasoning: "Requested an opening date" });
      fixture.failProjection = false;
      userId = (await prisma.user.create({ data: data() })).id;
      actorId = (await prisma.user.create({ data: data() })).id;
      memberId = (await prisma.user.create({ data: data() })).id;
      await prisma.admetosWorkspace.create({
        data: { workspaceId: userId, orgId: "org_" + randomUUID(), issuer },
      });
      await prisma.teamMember.createMany({
        data: [
          { workspaceId: userId, userId: actorId, role: "admin" },
          { workspaceId: userId, userId: memberId, role: "member" },
        ],
      });
      settings = await prisma.outreachSettings.create({
        data: {
          userId,
          sendWindowStart: 0,
          sendWindowEnd: 24,
          sendWindowDays: [0, 1, 2, 3, 4, 5, 6],
          postalAddress: "123 Example Road",
          maxDailySends: 100,
        },
      });
      contactId = (
        await prisma.contact.create({
          data: {
            userId,
            name: "Kim Doe",
            company: "Valve Works",
            location: "Texas, United States",
            email: toAddr,
            emailStatus: "verified",
          },
        })
      ).id;
      mailboxId = (
        await prisma.mailbox.create({
          data: {
            userId,
            status: "ACTIVE",
            credentials: "fixture",
            dailyCap: 100,
            email: "team@studio.test",
            displayName: "Jo",
            provider: "SMTP",
            lastSyncedAt: new Date(Date.now() - 1000),
          },
        })
      ).id;
    });
    afterEach(async () => {
      vi.unstubAllEnvs();
      await prisma.inboundLead.deleteMany({ where: { userId } });
      await prisma.suppression.deleteMany({ where: { userId } });
      await prisma.webhookEndpoint.deleteMany({ where: { userId } });
      await prisma.complianceCheck.deleteMany({ where: { userId } });
      await prisma.user.deleteMany({ where: { id: { in: [userId, actorId, memberId] } } });
    });

    const statement = "Our pilot reduced processing time by 28%.";
    const source = () => publish(human(), { statement, url: "https://case.example/pilot", days: 2 });
    it("binds approval to the exact active evidence and holds the draft if a source is withdrawn", async () => {
      const row = await draft({ body: statement });
      const missing = await reviewItem(ctx(), row.id);
      expect(missing.evidence).toMatchObject({ state: "needs_proof", findings: [{ issue: "measurement" }] });
      const result = await decideBatch(ctx(), { reviews: [{ id: row.id, ...missing.review }] }, true);
      expect(result).toMatchObject({ approved: 0, skipped: [{ issues: [{ code: "proof_measurement" }] }] });
      const pending = await req(row.id);
      const grant = await source();
      await expect(decideBatch(ctx(), { reviews: [pending] }, true)).rejects.toMatchObject({ status: 409 });
      const active = await reviewItem(ctx(), row.id);
      expect(active.evidence).toMatchObject({ state: "matched", findings: [{ quote: { id: grant.id } }] });
      const approved = await approve(row.id);
      expect((await reviewItem(ctx(), row.id)).decisions[0].sourceIds).toEqual([grant.id]);
      const now = new Date();
      expect(await claimRow(userId, approved.id, now)).toBe(true);
      await revoke(human(), grant.id!);
      expect(await attemptReservation(userId, approved, mailboxId, now)).toEqual({
        state: "hold",
        code: "evidence",
      });
      await source();
      expect(await attemptReservation(userId, approved, mailboxId, now)).toEqual({
        state: "hold",
        code: "approval",
      });
      expect((await get(approved.id)).sentAt).toBeNull();
      expect(fixture.deliver).not.toHaveBeenCalled();
    });
    it("keeps an unapproved measured result out of Gmail and holds it in autopilot", async () => {
      const row = await draft({ kind: "MANUAL", body: statement });
      const sender = await prisma.mailbox.update({ where: { id: mailboxId }, data: { provider: "GMAIL" } });
      await expect(
        prepareGmail(ctx(), await req(row.id), { id: sender.id, email: sender.email }),
      ).rejects.toMatchObject({ status: 409 });
      expect((await get(row.id)).status).toBe("PENDING_APPROVAL");
      const a = await draft({ body: statement });
      await setAutopilot(userId, { on: true, confirm: "autopilot", includeWaiting: true }, actorId);
      expect(await autopilotApprovePending(userId)).toEqual({ approved: 0, held: 1 });
      expect((await get(a.id)).status).toBe("HELD");
      const grant = await source();
      const b = await draft({ body: statement });
      expect(await autopilotApprovePending(userId)).toEqual({ approved: 1, held: 0 });
      const issued = await get(b.id),
        now = new Date();
      expect(await claimRow(userId, b.id, now)).toBe(true);
      await prisma.salesSource.update({
        where: { id: grant.id! },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      expect(await attemptReservation(userId, issued, mailboxId, now)).toEqual({
        state: "hold",
        code: "evidence",
      });
      expect(fixture.deliver).not.toHaveBeenCalled();
    });
    it("writes only tiny proof reports for current authorized campaign drafts, rejecting mixed or stale selections", async () => {
      const { id: campaignId } = await createCampaign(human(), { name: "Source check" });
      const a = await draft({ campaignId, body: statement });
      const b = await draft({ campaignId, body: statement.replace("28%", "38%") });
      const other = await draft({ body: statement });
      const grant = await source();
      const ref = { schemaVersion: 1, campaignId };
      const page = await reviewCampaignGrounding(human(), { ...ref, limit: 1 });
      expect(page.items).toHaveLength(1);
      const follow = { ...ref, after: page.next, expectedRevision: 1, expectedKnowledgeRevision: 1 };
      const second = await reviewCampaignGrounding(human(), follow);
      expect(new Set([...page.items, ...second.items].map((d) => d.id))).toEqual(new Set([a.id, b.id]));
      expect(second.next).toBeNull();
      const q = { ...ref, expectedRevision: 1, stepIds: [b.id, a.id], draftRevisions: [0, 0] };
      const report = await reviewCampaignGrounding({ userId, actor: "internal:" + actorId }, q);
      expect(report.items).toMatchObject([
        { id: b.id, state: "needs_proof", issues: ["measurement"] },
        { id: a.id, state: "matched", sourceIds: [grant.id] },
      ]);
      for (const value of [
        contactId,
        userId,
        toAddr,
        "28%",
        "case.example",
        "subject",
        "body",
        "proof_measurement",
      ])
        expect(JSON.stringify(report)).not.toContain(value);
      for (const patch of [
        { stepIds: [other.id, b.id] },
        { expectedRevision: 2 },
        { draftRevisions: [0, 1] },
      ])
        await expect(reviewCampaignGrounding(human(), { ...q, ...patch })).rejects.toMatchObject({
          status: 409,
        });
      for (const patch of [
        { stepIds: [a.id, a.id] },
        { draftRevisions: [1] },
        { limit: 2 },
        { userId },
        { body: "claim" },
      ])
        expect(() => reviewCampaignGrounding(human(), { ...q, ...patch })).toThrow();
      await revoke(human(), grant.id!);
      await expect(reviewCampaignGrounding(human(), follow)).rejects.toMatchObject({ status: 409 });
      expect((await reviewCampaignGrounding(human(), q)).items[1].issues).toEqual(["unavailable"]);
      await prisma.outreachSettings.update({ where: { userId }, data: { agentAccessEnabled: false } });
      await expect(
        reviewCampaignGrounding({ userId, actor: "internal:" + actorId }, q),
      ).rejects.toMatchObject({ status: 403 });
    });
    it("keeps new arrivals outside the batch, holds defects, refuses stale, repeated and cross-actor selections", async () => {
      const a = await draft(),
        b = await draft({ body: "Hi {{first_name}}" });
      const reviews = (await listForReview(ctx(), { status: ["PENDING_APPROVAL"] })).map((r) => ({
        id: r.id,
        ...r.review,
      }));
      const late = await draft();
      expect(reviews).toHaveLength(2);
      for (const raw of [
        {},
        { reviews: [] },
        { reviews: [reviews[0], reviews[0]] },
        { reviews: [{ ...reviews[1], proof: "invalid" }] },
      ]) {
        await expect(decideBatch(ctx(), raw)).rejects.toMatchObject({ status: 400 });
      }
      await expect(decideBatch({ userId, actorId: memberId }, { reviews })).rejects.toMatchObject({
        status: 409,
      });
      expect(await prisma.salesMailDecision.count({ where: { email: { userId } } })).toBe(0);
      const batch = await decideBatch(ctx(), { reviews });
      expect(batch.approvedIds).toEqual([a.id]);
      expect(batch.skipped.map((s) => s.id)).toEqual([b.id]);
      expect(await get(late.id)).toMatchObject({ status: "PENDING_APPROVAL", reviewRevision: 0 });
      expect(await get(b.id)).toMatchObject({
        status: "HELD",
        approvalStamp: null,
        approvedBy: null,
        reviewRevision: 1,
      });
      const display = await reviewItem({ userId, actorId: memberId }, a.id);
      expect(display).toMatchObject({
        status: "APPROVED",
        approvedBy: "Teammate",
        review: { revision: 1 },
        decisions: [{ actor: "Teammate", action: "approve" }],
      });
      for (const k of [actorId, "approvalStamp", "credentials"])
        expect(JSON.stringify(display)).not.toContain(k);
      await expect(decideBatch(ctx(), { reviews })).rejects.toMatchObject({ status: 409 });
      expect(fixture.deliver).not.toHaveBeenCalled();
    });

    it("does not authorize an old draft after changes to contact, mailbox, signature, footer or another selection", async () => {
      const { id } = await draft();
      const b = await draft();
      const stale = async (change: () => Promise<unknown>) => {
        const reviews = [await req(id), await req(b.id)];
        await change();
        await expect(decideBatch(ctx(), { reviews })).rejects.toMatchObject({ status: 409 });
        expect((await get(id)).reviewRevision).toBe(0);
      };
      await stale(() => prisma.contact.update({ where: { id: contactId }, data: { name: "Kelly" } }));
      await stale(() => prisma.mailbox.update({ where: { id: mailboxId }, data: { displayName: "Gwen" } }));
      await stale(() =>
        prisma.outreachSettings.update({ where: { userId }, data: { postalAddress: "Different Road" } }),
      );
      await stale(() =>
        prisma.outreachSettings.update({ where: { userId }, data: { signatureHtml: "<b>Gwen</b>" } }),
      );
      const second = await req(b.id);
      await stale(() => decideOne(ctx(), second, { action: "edit", patch: { subject: "Another subject" } }));
      await expect(decideOne(ctx(), second, { action: "reject" })).rejects.toMatchObject({ status: 409 });
      expect((await get(b.id)).status).toBe("PENDING_APPROVAL");
    });

    it("serializes 32 competing decisions into one durable receipt", async () => {
      const q = await req((await draft()).id);
      const results = await Promise.allSettled(
        Array.from({ length: 32 }, (_, i) =>
          i % 2
            ? decideOne(ctx(), q, { action: "edit", patch: { body: "Update " + i } })
            : decideOne(ctx(), q, { action: "reject" }),
        ),
      );
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const refused = results.filter((r) => r.status === "rejected").map((r) => r.reason.status);
      expect(refused).toEqual(Array(31).fill(409));
      expect(await prisma.salesMailDecision.count({ where: { emailId: q.id } })).toBe(1);
      expect((await get(q.id)).reviewRevision).toBe(1);
      if (process.env.SCALAR_MEASURE_OPERATIONS) console.log("dispatch race", results.length, refused.length);
    });

    it("pages stable rows sharing timestamps, honors ownership, and gives agents compact receipts only", async () => {
      const createdAt = new Date();
      const drafts = await Promise.all(
        Array.from({ length: 11 }, (_, i) => draft({ createdAt, subject: "Fixture " + i })),
      );
      await draft({ userId: memberId });
      await draft({ contactId: (await prisma.contact.create({ data: { userId: memberId } })).id });
      const query = { view: "waiting", limit: 3, search: "valve" };
      const first = await readQueue(ctx(), query);
      expect(first.count).toBe(11);
      const ids = first.rows.map((r) => r.id);
      await decideOne(ctx(), await req(ids.at(-1)!), { action: "reject" });
      let cursor = first.next;
      while (cursor) {
        const page = await readQueue(ctx(), { ...query, cursor });
        ids.push(...page.rows.map((r) => r.id));
        cursor = page.next;
      }
      expect(ids).toEqual(drafts.map((r) => r.id).sort());
      for (const change of [{ view: "sent" }, { search: "new" }, { cursor: "badvalue!" }]) {
        await expect(readQueue(ctx(), { ...query, cursor: first.next, ...change })).rejects.toBeInstanceOf(
          Error,
        );
      }
      await expect(
        readQueue({ userId, actorId: memberId }, { ...query, cursor: first.next }),
      ).rejects.toMatchObject({ status: 409 });
      expect((await readQueue(ctx(), { search: "%" })).count).toBe(0);
      expect((await readQueue(ctx(), { view: "open" })).count).toBe(10);
      const agent = await compactOutbox({ userId, actor: "internal:" + actorId }, { focus: ids[2] });
      expect(agent.items).toMatchObject([{ id: ids[2], last: { action: "reject" }, revision: 1 }]);
      const raw = JSON.stringify(agent);
      for (const value of [
        toAddr,
        actorId,
        subject,
        "Fixture",
        "proof",
        "approvalStamp",
        "body",
        "signature",
        "recipient",
      ])
        expect(raw).not.toContain(value);
      await prisma.outreachSettings.update({ where: { userId }, data: { agentAccessEnabled: false } });
      await expect(compactOutbox({ userId, actor: "internal:" + actorId }, {})).rejects.toMatchObject({
        status: 403,
      });
    });

    it("holds a changed approved sender and never reserves a legacy email without evidence", async () => {
      const row = await approve((await draft()).id);
      await prisma.mailbox.update({ where: { id: mailboxId }, data: { email: "replacement@studio.test" } });
      expect((await sendOne(userId, row.id, settings)).outcome).toBe("held");
      const prior = await draft({ approvedBy: actorId, status: "APPROVED", approvedAt: new Date() });
      expect((await sendOne(userId, prior.id, settings)).outcome).toBe("held");
      expect(fixture.deliver).not.toHaveBeenCalled();
    });

    it.each(["email", "social"])("checks a late %s opt-out inside the reservation", async (source) => {
      const row = await approve((await draft()).id);
      const now = new Date();
      expect(await claimRow(userId, row.id, now)).toBe(true);
      const data = { contactId, direction: "INBOUND" as const, body: "Please unsubscribe me." };
      if (source === "email") await prisma.contactEmail.create({ data });
      else await prisma.contactSocialMessage.create({ data: { ...data, channel: "LINKEDIN" } });
      expect(await attemptReservation(userId, row, mailboxId, now)).toEqual({
        state: "hold",
        code: "history",
      });
      expect((await get(row.id)).sentAt).toBeNull();
      expect(fixture.deliver).not.toHaveBeenCalled();
    });
    it("applies the latest mailbox, proof, office window, capacity and stop before reserving", async () => {
      const row = await approve((await draft()).id),
        now = new Date();
      expect(await claimRow(userId, row.id, now)).toBe(true);
      const attempt = () => attemptReservation(userId, row, mailboxId, now);
      expect(await attemptReservation(userId, { ...row, subject: "Stale" }, mailboxId, now)).toMatchObject({
        state: "hold",
      });
      await prisma.outreachSettings.update({ where: { userId }, data: { sendWindowDays: [] } });
      expect(await attempt()).toEqual({ state: "wait", code: "office_hours" });
      await prisma.outreachSettings.update({
        where: { userId },
        data: { sendWindowDays: [0, 1, 2, 3, 4, 5, 6], maxDailySends: 0 },
      });
      expect(await attempt()).toEqual({ state: "wait", code: "capacity" });
      await prisma.outreachSettings.update({ where: { userId }, data: { maxDailySends: 100 } });
      await prisma.suppression.create({
        data: { userId, kind: "DOMAIN", value: "factory.test", reason: "manual" },
      });
      expect(await attempt()).toEqual({ state: "hold", code: "suppressed" });
      expect((await get(row.id)).sentAt).toBeNull();
    });
    it("lets members stop autopilot and only current admins delegate with a precise confirmation", async () => {
      const start = { on: true, confirm: "autopilot", includeWaiting: true };
      await expect(setAutopilot(userId, start, memberId)).rejects.toMatchObject({ status: 403 });
      await expect(setAutopilot(userId, { on: true }, actorId)).rejects.toMatchObject({ status: 400 });
      const [a, b, c] = await Promise.all([draft(), draft({ kind: "REPLY" }), draft({ kind: "MANUAL" })]);
      expect((await setAutopilot(userId, start, actorId)).autopilot).toBe(true);
      expect(await autopilotApprovePending(userId)).toMatchObject({ approved: 1, held: 0 });
      expect((await get(a.id)).approvedBy).toBe("autopilot");
      expect((await get(b.id)).approvedBy).toBeNull();
      expect((await get(c.id)).approvedBy).toBeNull();
      expect((await setAutopilot(userId, { on: false }, memberId)).pulledBack).toBe(1);
      expect(await get(a.id)).toMatchObject({
        approvedBy: null,
        approvalStamp: null,
        reviewRevision: 2,
        status: "PENDING_APPROVAL",
      });
      expect((await reviewItem(ctx(), a.id)).decisions.map((d) => d.action)).toEqual(["withdraw", "approve"]);
      await prisma.outreachSettings.update({ where: { userId }, data: { agentAccessEnabled: false } });
      await expect(setAutopilot(userId, start, actorId)).rejects.toMatchObject({ status: 409 });
    });

    it("limits the mandate to new work by default and keeps withdrawn approvals with a person", async () => {
      const waiting = await draft({ createdAt: new Date(Date.now() - 60000) });
      const start = { on: true, confirm: "autopilot" };
      const now = await setAutopilot(userId, start, actorId);
      expect(now.includeWaiting).toBe(false);
      const current = await draft({ createdAt: new Date(+now.autopilotSince! + 1) });
      expect(await autopilotApprovePending(userId)).toEqual({ approved: 1, held: 0 });
      expect((await get(waiting.id)).status).toBe("PENDING_APPROVAL");
      expect((await get(current.id)).status).toBe("APPROVED");
      expect((await setAutopilot(userId, { on: false }, memberId)).pulledBack).toBe(1);
      await setAutopilot(userId, { ...start, includeWaiting: true }, actorId);
      expect(await autopilotApprovePending(userId)).toEqual({ approved: 1, held: 0 });
      expect((await get(waiting.id)).status).toBe("APPROVED");
      expect((await get(current.id)).status).toBe("PENDING_APPROVAL");
    });
    it("rechecks the admin across demotion and re-promotion without withdrawing personal review", async () => {
      const personal = await approve((await draft({ kind: "MANUAL" })).id);
      const other = await draft();
      await setAutopilot(userId, { on: true, confirm: "autopilot", includeWaiting: true }, actorId);
      expect((await autopilotApprovePending(userId)).approved).toBe(1);
      await prisma.$transaction(async (tx) => {
        await lockMembership(tx, userId);
        await withdrawAdmin(tx, userId, actorId);
        await tx.teamMember.updateMany({
          where: { workspaceId: userId, userId: actorId },
          data: { role: "member" },
        });
      });
      await prisma.teamMember.updateMany({
        where: { workspaceId: userId, userId: actorId },
        data: { role: "admin" },
      });
      expect((await get(other.id)).status).toBe("PENDING_APPROVAL");
      expect((await get(personal.id)).status).toBe("APPROVED");
      expect(await autopilotApprovePending(userId)).toEqual({ approved: 0, held: 0 });
    });

    it("handles 200 human and 200 concurrent policy decisions without N+1 compliance lookups", async () => {
      const batch = (kind: "MANUAL" | "COLD") =>
        prisma.outboundEmail.createMany({
          data: Array.from({ length: 200 }, (_, i) => ({
            userId,
            contactId,
            mailboxId,
            kind,
            toAddr,
            subject: subject + " " + i,
            body: i % 10 === 0 ? "Hi {{name}}" : body,
          })),
        });
      await batch("MANUAL");
      const reviews = (await listForReview(ctx(), { status: ["PENDING_APPROVAL"], limit: 200 })).map((r) => ({
        id: r.id,
        ...r.review,
      }));
      expect(reviews).toHaveLength(200);
      const start = performance.now();
      expect((await decideBatch(ctx(), { reviews })).approved).toBe(180);
      const time = Math.round(performance.now() - start);
      await batch("COLD");
      await setAutopilot(userId, { on: true, confirm: "autopilot", includeWaiting: true }, actorId);
      const at = performance.now();
      const outcomes = await Promise.all(
        Array.from({ length: 4 }, () => autopilotApprovePending(userId, [], 50)),
      );
      expect(outcomes.reduce((n, o) => n + o.approved, 0)).toBe(180);
      expect(outcomes.reduce((n, o) => n + o.held, 0)).toBe(20);
      expect(await prisma.salesMailDecision.count({ where: { email: { userId } } })).toBe(400);
      expect(await prisma.complianceCheck.count({ where: { userId } })).toBe(0);
      expect(fixture.deliver).not.toHaveBeenCalled();
      if (process.env.SCALAR_MEASURE_OPERATIONS)
        console.log(
          "dispatch approvals",
          reviews.length,
          "human ms",
          time,
          "4 policy workers ms",
          Math.round(performance.now() - at),
        );
    });

    it("withdraws pre-reservation claims with the member and preserves in-flight evidence", async () => {
      const a = await approve((await draft()).id),
        b = await approve((await draft()).id);
      const c = await draft();
      await setAutopilot(userId, { on: true, confirm: "autopilot", includeWaiting: true }, actorId);
      expect((await autopilotApprovePending(userId)).approved).toBe(1);
      const now = new Date();
      for (const d of [a, b]) expect(await claimRow(userId, d.id, now)).toBe(true);
      expect((await attemptReservation(userId, b, mailboxId, now)).state).toBe("reserved");
      await prisma.$transaction(async (tx) => {
        await lockMembership(tx, userId);
        await tx.teamMember.deleteMany({ where: { workspaceId: userId, userId: actorId } });
        await withdrawWork(tx, userId, { person: actorId });
      });
      for (const item of [a, c])
        expect(await get(item.id)).toMatchObject({
          status: "PENDING_APPROVAL",
          claimedAt: null,
          approvalStamp: null,
          reviewRevision: 2,
        });
      expect(await get(b.id)).toMatchObject({ status: "SENDING", approvedBy: actorId, sentAt: now });
      expect((await attemptReservation(userId, a, mailboxId, now)).state).not.toBe("reserved");
      expect((await prisma.outreachSettings.findUniqueOrThrow({ where: { userId } })).autopilot).toBe(false);
      await expect(compactOutbox(human(), {})).rejects.toMatchObject({ status: 403 });
    });

    it("replays only the CRM transaction after a fault at the event boundary, without duplicate sends or stage regression", async () => {
      const campaign = await prisma.campaign.create({
        data: { userId, name: "West", status: "ACTIVE", followUpDays: [4, 5] },
      });
      const enrollment = await prisma.campaignEnrollment.create({
        data: { userId, campaignId: campaign.id, contactId },
      });
      const endpoint = await prisma.webhookEndpoint.create({
        data: { userId, url: "https://hooks.example.invalid/", secret: "fixture" },
      });
      const row = await approve((await draft({ campaignId: campaign.id, enrollmentId: enrollment.id })).id);
      fixture.failProjection = true;
      expect(await sendOne(userId, row.id, settings)).toMatchObject({
        outcome: "sent",
        detail: "CRM reconciliation needed",
      });
      const sent = await get(row.id);
      expect(sent).toMatchObject({
        status: "SENT",
        mirrorPending: true,
        mirroredAt: null,
        deliveryFrom: "team@studio.test",
      });
      const count = async () =>
        Promise.all([
          prisma.contactEmail.count({ where: { contactId } }),
          prisma.activity.count({ where: { contactId } }),
          prisma.webhookDelivery.count({ where: { endpointId: endpoint.id } }),
        ]);
      expect(await count()).toEqual([0, 0, 0]);
      expect((await readQueue(ctx(), { view: "history" })).rows.map((r) => r.id)).toEqual([row.id]);
      expect(
        (await prisma.campaignEnrollment.findUniqueOrThrow({ where: { id: enrollment.id } })).nextStep,
      ).toBe(0);
      expect(await reconcileSent(userId)).toEqual({ checked: 1, written: 0, errors: 1, interrupted: false });
      const newer = new Date(Date.now() + 1000);
      await prisma.contact.update({
        where: { id: contactId },
        data: { status: "REPLIED", lastContactedAt: newer },
      });
      fixture.failProjection = false;
      await Promise.all(Array.from({ length: 12 }, () => mirrorSent(userId, row.id)));
      expect(await count()).toEqual([1, 1, 1]);
      expect((await readQueue(ctx(), { view: "history" })).count).toBe(0);
      expect(await prisma.contact.findUniqueOrThrow({ where: { id: contactId } })).toMatchObject({
        lastContactedAt: newer,
        status: "REPLIED",
      });
      expect(await prisma.contactEmail.findFirstOrThrow({ where: { contactId } })).toMatchObject({
        subject,
        body: body + sent.deliveryFooter,
      });
      expect(
        await prisma.campaignEnrollment.findUniqueOrThrow({ where: { id: enrollment.id } }),
      ).toMatchObject({
        nextStep: 1,
        nextDueAt: new Date(+sent.sentAt! + 4 * 86400000),
      });
      expect(await reconcileSent(userId)).toEqual({ checked: 0, written: 0, errors: 0, interrupted: false });
      expect((await sendOne(userId, row.id, settings)).outcome).toBe("skipped");
      expect(fixture.deliver).toHaveBeenCalledTimes(1);
    });

    it.each([false, true])(
      "never retries an ambiguous provider result, confirmed sent = %s",
      async (delivered) => {
        const { id } = await approve((await draft()).id);
        fixture.deliver.mockRejectedValueOnce(new MaybeSentError("Receipt timed out"));
        expect((await sendOne(userId, id, settings)).outcome).toBe("maybe_sent");
        const check = await req(id);
        for (let i = 0; i < 2; i++) await sendDue({ userId });
        expect((await get(id)).status).toBe("MAYBE_SENT");
        await expect(decideOne(ctx(), check, { action: "cancel" })).rejects.toMatchObject({ status: 409 });
        if (delivered)
          await expect(
            decideOne(ctx(), check, { action: "mark_sent", sentAt: new Date(Date.now() + 60000) }),
          ).rejects.toMatchObject({ status: 400 });
        await decideOne(ctx(), check, { action: delivered ? "mark_sent" : "not_sent" });
        await expect(decideOne(ctx(), check, { action: "not_sent" })).rejects.toMatchObject({ status: 409 });
        await sendDue({ userId });
        expect((await get(id)).status).toBe(delivered ? "SENT" : "CANCELLED");
        expect(await prisma.contactEmail.count({ where: { contactId } })).toBe(delivered ? 1 : 0);
        expect(fixture.deliver).toHaveBeenCalledTimes(1);
      },
    );

    it("requires a single human Gmail reservation and a confirmed outcome without any provider calls", async () => {
      const row = await draft({ kind: "MANUAL", mailboxId: null });
      const current = await reviewItem(ctx(), row.id);
      expect(current.gmail).toBeNull();
      expect("composeUrl" in current).toBe(false);
      const mailbox = await prisma.mailbox.update({ where: { id: mailboxId }, data: { provider: "GMAIL" } });
      const sender = { id: mailboxId, email: mailbox.email };
      const seen = await req(row.id);
      expect((await reviewItem(ctx(), row.id)).gmail).toEqual(sender);
      await expect(
        prepareGmail(ctx(), seen, { ...sender, email: "stale@fixture.test" }),
      ).rejects.toMatchObject({ status: 409 });
      const results = await Promise.allSettled(
        Array.from({ length: 6 }, () => prepareGmail(ctx(), seen, sender)),
      );
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const link = results.find((r) => r.status === "fulfilled");
      if (!link || link.status !== "fulfilled") throw Error("Missing Gmail result");
      const url = new URL(link.value.composeUrl);
      expect(url.origin).toBe("https://mail.google.com");
      expect(url.searchParams.get("authuser")).toBe(sender.email);
      expect(url.searchParams.get("to")).toBe(toAddr);
      expect(url.searchParams.get("body")).toContain(settings.postalAddress);
      expect(await get(row.id)).toMatchObject({ mailboxId, status: "MAYBE_SENT", reviewRevision: 1 });
      expect((await sendOne(userId, row.id, settings)).outcome).toBe("skipped");
      expect(fixture.deliver).not.toHaveBeenCalled();
      await decideOne(ctx(), await req(row.id), { action: "not_sent" });
      expect((await get(row.id)).status).toBe("CANCELLED");
      expect(await prisma.salesMailDecision.count({ where: { emailId: row.id } })).toBe(2);
    });

    it("rolls back manual handoff when capacity, campaign policy or recipient checks do not allow it", async () => {
      const row = await draft({ kind: "MANUAL" });
      const mailbox = await prisma.mailbox.update({
        where: { id: mailboxId },
        data: { provider: "GMAIL", status: "PAUSED" },
      });
      const sender = { id: mailboxId, email: mailbox.email };
      const seen = await req(row.id);
      await expect(prepareGmail(ctx(), seen, sender)).rejects.toMatchObject({ status: 409 });
      await prisma.mailbox.update({
        where: { id: mailboxId },
        data: { status: "ACTIVE", campaignIds: ["another"] },
      });
      await expect(prepareGmail(ctx(), seen, sender)).rejects.toMatchObject({ status: 409 });
      await prisma.mailbox.update({ where: { id: mailboxId }, data: { campaignIds: [] } });
      await prisma.outreachSettings.update({ where: { userId }, data: { maxDailySends: 0 } });
      await expect(prepareGmail(ctx(), seen, sender)).rejects.toMatchObject({ status: 409 });
      expect(await get(row.id)).toMatchObject({
        status: "PENDING_APPROVAL",
        reviewRevision: 0,
        sentAt: null,
        approvedAt: null,
      });
      expect(await prisma.salesMailDecision.count({ where: { emailId: row.id } })).toBe(0);
    });

    it("treats manual reports as first contact and declines uncertain or reassigned addresses before spending", async () => {
      const wrong = await createLead(userId, { name: "Someone Else", email: toAddr, draft: true });
      expect(wrong.lead.contactId).toBeNull();
      expect(wrong.draftId).toBeNull();
      await expect(
        createLead(userId, { email: toAddr + ",other@second.test", draft: true }),
      ).rejects.toMatchObject({ status: 400 });
      expect(fixture.writer).not.toHaveBeenCalled();
      const entry = await createLead(userId, {
        email: toAddr.toUpperCase(),
        name: "Kim Doe",
        company: "Valve Works",
        draft: true,
        message: "Seller notes",
      });
      expect(entry.lead.contactId).toBe(contactId);
      expect(fixture.writer).toHaveBeenCalledWith(
        userId,
        expect.objectContaining({ kind: "manual", latest: "Seller notes" }),
      );
      expect(await get(entry.draftId!)).toMatchObject({
        leadId: entry.lead.id,
        kind: "MANUAL",
        status: "PENDING_APPROVAL",
      });
      const confirmed = await approve(entry.draftId!);
      await prisma.contact.create({ data: { userId, name: "Kim Doe", email: toAddr.toUpperCase() } });
      const ambiguous = await createLead(userId, { email: toAddr, draft: true });
      expect(ambiguous.lead.contactId).toBeNull();
      expect((await sendOne(userId, confirmed.id, settings)).outcome).toBe("held");
      expect(fixture.deliver).not.toHaveBeenCalled();
      expect(fixture.writer).toHaveBeenCalledTimes(1);
    });

    it("keeps paid attempts below the daily cap when many agents run at once", async () => {
      const emails = Array.from({ length: 12 }, (_, i) => "entry" + i + "@factory.test");
      await prisma.inboundLead.createMany({
        data: Array.from({ length: LEAD_DRAFTS_PER_DAY - 3 }, () => ({
          userId,
          draftRequestedAt: new Date(),
        })),
      });
      fixture.writer.mockResolvedValueOnce(null);
      const results = await Promise.all(emails.map((email) => createLead(userId, { email, draft: true })));
      expect(fixture.writer).toHaveBeenCalledTimes(3);
      expect(results.filter((r) => r.draftId)).toHaveLength(2);
      const entries = await Promise.all(
        emails.map(() => createLead(userId, { email: "shared@factory.test" })),
      );
      expect(new Set(entries.map((r) => r.lead.contactId)).size).toBe(1);
      expect(entries[0].lead.contactId).toBeTruthy();
    });

    it("locks a form source, creates one answer on concurrent retries, and resolves only that submission", async () => {
      const form = async (offset = 0) =>
        prisma.mailMessage.create({
          data: {
            userId,
            mailboxId,
            providerMessageId: randomUUID(),
            direction: "INBOUND",
            fromAddr: "notice@typeform.com",
            receivedAt: new Date(Date.now() + offset),
            intent: "form_lead",
            needsHuman: true,
            senderDomainVerified: true,
            body: "Name: Kim Doe\nEmail: " + toAddr + "\nCompany: Valve Works\nMessage: Opening date?",
          },
        });
      const a = await form(),
        b = await form();
      const attempts = await Promise.all(
        Array.from({ length: 8 }, () => processFormMail(userId, a, "Typeform")),
      );
      expect(new Set(attempts.map((r) => r.leadId)).size).toBe(1);
      const first = attempts.find((r) => r.draftId)!;
      expect(fixture.writer).toHaveBeenCalledTimes(1);
      expect(fixture.writer).toHaveBeenCalledWith(userId, expect.objectContaining({ kind: "lead" }));
      const second = await processFormMail(userId, b, "Typeform");
      const approved = await approve(first.draftId!);
      expect(approved).toMatchObject({ kind: "LEAD_ANSWER", leadId: first.leadId });
      expect((await sendOne(userId, approved.id, settings)).outcome).toBe("sent");
      const lead = async (id: string) => prisma.inboundLead.findUniqueOrThrow({ where: { id } });
      const needs = async (id: string) =>
        (await prisma.mailMessage.findUniqueOrThrow({ where: { id } })).needsHuman;
      expect((await lead(first.leadId)).status).toBe("answered");
      expect((await lead(second.leadId)).status).toBe("new");
      expect(await needs(a.id)).toBe(false);
      expect(await needs(b.id)).toBe(true);
      await approve(second.draftId!);
      await updateLeadStatus(userId, second.leadId, "dismissed");
      expect((await get(second.draftId!)).status).toBe("CANCELLED");
      expect(await needs(b.id)).toBe(false);
      await updateLeadStatus(userId, second.leadId, "new");
      expect(await needs(b.id)).toBe(true);
      expect((await sendOne(userId, second.draftId!, settings)).outcome).toBe("skipped");
      const future = await processFormMail(userId, await form(120000), "Typeform");
      expect(future.draftId).toBeNull();
      expect(fixture.writer).toHaveBeenCalledTimes(2);
      expect(fixture.deliver).toHaveBeenCalledTimes(1);
    });

    it("drops the result if the lead was dismissed while the writer was working", async () => {
      const { lead } = await createLead(userId, { email: toAddr });
      fixture.writer.mockImplementationOnce(async () => {
        await updateLeadStatus(userId, lead.id, "dismissed");
        return { body, reasoning: "test" };
      });
      const input = { leadId: lead.id, contactId, email: toAddr };
      expect(await Promise.all(Array.from({ length: 8 }, () => draftLeadAnswer(userId, input)))).toEqual(
        Array(8).fill(null),
      );
      expect(fixture.writer).toHaveBeenCalledTimes(1);
      expect(await prisma.outboundEmail.count({ where: { leadId: lead.id } })).toBe(0);
    });

    it("requires an eligible inbound before exempting a draft from cold controls and permits only one response", async () => {
      const inReplyTo = "provider-fixture",
        threadId = "thread-fixture",
        kind = "REPLY";
      async function reply() {
        return approve((await draft({ kind, threadId, inReplyTo })).id);
      }
      expect((await sendOne(userId, (await reply()).id, settings)).outcome).toBe("held");
      await prisma.mailMessage.create({
        data: {
          userId,
          mailboxId,
          contactId,
          fromAddr: toAddr,
          toAddr: "team@studio.test",
          direction: "INBOUND",
          receivedAt: new Date(),
          threadId,
          providerMessageId: inReplyTo,
          senderDomainVerified: true,
          intent: "question",
        },
      });
      const rows = await Promise.all(Array.from({ length: 5 }, () => reply()));
      const sent = await Promise.all(rows.map((x) => sendOne(userId, x.id, settings)));
      expect(sent.filter((r) => r.outcome === "sent")).toHaveLength(1);
      expect(fixture.deliver).toHaveBeenCalledTimes(1);
    });
  },
);
