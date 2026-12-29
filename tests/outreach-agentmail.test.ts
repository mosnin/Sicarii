import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import {stamp} from "@/lib/outreach/review-proof";
import { sendOne, claimRow, reserveSend } from "@/lib/outreach/sender";
import { draftReplyForMessage } from "@/lib/outreach/reply-handler";
import {
  updateMailbox,
  removeMailbox,
  upsertOAuthMailbox,
  testMailbox,
  sendingStatus,
} from "@/lib/outreach/mailbox-operations";
import { seal, sealJson } from "@/lib/outreach/secret-box";
import { syncMailbox, holdReason } from "@/lib/outreach/inbox-sync";
import { agentMailProvider } from "@/lib/outreach/providers/agentmail";
import type { OutboundKind, OutreachSettings } from "@/generated/prisma/client";

const uid = () => randomUUID().replaceAll("-", "");
const domain = "test.invalid";
const email = "team@" + domain;
const recipient = "jordan@buyer.test";
const issuer = "https://accounts.example.test";
const requestId = "request_for_lab";
const threadId = "thread_1";
const origin = "https://api.agentmail.to/v0";
const inReplyTo = "<buyer@inbound.test>";
const subject = "Re: Project";
const body = "We can meet on Friday. Does 3 pm work for you?";
describe.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1")(
  "approved responses on a synthetic AgentMail transport",
  () => {
    let userId: string,
      contactId: string,
      mailboxId: string,
      messageId: string,
      sendCount: number,
      settings: OutreachSettings;
    let intercept: (path: string) => Promise<Response | undefined>;
    const admin = () => ({ actor: { id: userId }, account: { id: userId }, workspaceRole: "admin" });
    const mailbox = () => prisma.mailbox.findUniqueOrThrow({ where: { id: mailboxId } });
    const start = async (kind: OutboundKind = "REPLY", message=inReplyTo) => {
      const draft=await prisma.outboundEmail.create({
        data: {
          userId,
          contactId,
          mailboxId,
          kind,
          toAddr: recipient,
          subject,
          body,
          status: "APPROVED",
          approvedBy: userId,
          approvedAt: new Date(),
          threadId,
          inReplyTo:message,reviewRevision:1,
        },
      });
      return prisma.outboundEmail.update({where:{id:draft.id},data:{approvalStamp:stamp(draft,settings,userId,draft.approvedAt!,1,await mailbox())}});
    };
    beforeEach(async () => {
      vi.stubEnv("MAILBOX_SECRET_KEY", randomBytes(32).toString("hex"));
      vi.stubEnv("ADMETOS_ISSUER", issuer);
      userId = (
        await prisma.user.create({
          data: {
            clerkId: "test-" + uid(),
            email: uid() + "@example.test",
            agentMailApiKey: seal("lab_provider"),
          },
        })
      ).id;
      await prisma.admetosWorkspace.create({ data: { issuer, workspaceId: userId, orgId: "org_" + uid() } });
      await prisma.teamMember.create({ data: { userId, workspaceId: userId, role: "admin" } });
      settings = await prisma.outreachSettings.create({ data: { userId } });
      mailboxId = (
        await prisma.mailbox.create({
          data: {
            userId,
            email,
            provider: "AGENTMAIL",
            credentials: sealJson({ inbox: email, domainId: domain, requestId }),
          },
        })
      ).id;
      contactId = (
        await prisma.contact.create({
          data: { userId, email: recipient, name: "Jordan Green", emailStatus: "verified" },
        })
      ).id;
      messageId = (
        await prisma.mailMessage.create({
          data: {
            userId,
            contactId,
            mailboxId,
            fromAddr: recipient,
            senderDomainVerified: true,
            toAddr: email,
            receivedAt: new Date(Date.now() - 60000),
            intent: "question",
            threadId,
            direction: "INBOUND",
            providerMessageId: inReplyTo,
          },
        })
      ).id;
      sendCount = 0;
      intercept = async () => undefined;
      vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
        expect(input.startsWith(origin + "/")).toBe(true);
        expect(init.redirect).toBe("error");
        expect(new Headers(init.headers).get("authorization")).toBe("Bearer lab_provider");
        const path = init.method + " " + decodeURIComponent(input.slice(origin.length));
        const override = await intercept(path);
        if (override) return override;
        if (path === "GET /inboxes/" + email)
          return Response.json({ inbox_id: email, email, client_id: requestId, status: "active" });
        if (path === "GET /domains/" + domain)
          return Response.json({
            domain,
            domain_id: domain,
            status: "VERIFIED",
            inbound_enabled: true,
            feedback_enabled: true,
            records: [{ type: "MX", name: domain, value: "mx.example.test", status: "VALID" }],
          });
        if (path === "POST /inboxes/" + email + "/messages/send") {
          sendCount++;
          expect(JSON.parse(String(init.body))).toMatchObject({
            to: [recipient],
            subject,
            text: body,
            track_opens: false,
            headers: { "In-Reply-To": inReplyTo },
          });
          return Response.json({ message_id: "accepted_1", thread_id: threadId });
        }
        throw Error("Unexpected provider route");
      });
    });
    afterEach(async () => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await prisma.suppression.deleteMany({ where: { userId } });
      await prisma.user.delete({ where: { id: userId } });
    });

    function incoming(id: string, extra: Record<string, unknown> = {}) {
      return {
        inbox_id: email,
        message_id: id,
        thread_id: threadId,
        timestamp: "2026-11-01T09:00:00.000Z",
        from: "Jordan <" + recipient + ">",
        to: ["someone@other.test", "Team <" + email + ">"],
        labels: ["received"],
        subject: "Question",
        text: "Is Friday possible?",
        headers: { "Authentication-Results": "dmarc=pass" },
        authentication_results: { dmarc: "pass", dmarc_domain: "buyer.test" },
        ...extra,
      };
    }
    const root = "GET /inboxes/" + email + "/messages";
    it("keeps equal timestamps across pages, matches the inbox and bounds concurrency", async () => {
      let pending = 0,
        maximum = 0;
      const seen: URLSearchParams[] = [];
      intercept = async (path) => {
        if (path.startsWith(root + "?")) {
          const query = new URLSearchParams(path.split("?")[1]);
          seen.push(query);
          const page = query.get("page_token");
          const messages = Array.from({ length: page ? 2 : 25 }, (_, i) => ({
            inbox_id: email,
            message_id: "r" + (i + (page ? 25 : 0)),
          }));
          return Response.json({ messages, next_page_token: page ? null : "pg_2" });
        }
        if (path.startsWith(root + "/")) {
          maximum = Math.max(++pending, maximum);
          await new Promise((done) => setTimeout(done, 2));
          pending--;
          return Response.json(incoming(path.split("/").at(-1)!));
        }
      };
      const box = await mailbox();
      const first = await agentMailProvider.fetchSince(box, "2026-11-01T09:00:00.000Z");
      expect(JSON.parse(first.cursor!)).toMatchObject({ page: "pg_2", after: "2026-11-01T08:59:59.000Z" });
      const last = await agentMailProvider.fetchSince(box, first.cursor);
      expect(seen[1].get("before")).toBe(seen[0].get("before"));
      expect(seen[1].get("after")).toBe(seen[0].get("after"));
      expect(seen[1].get("page_token")).toBe("pg_2");
      expect(maximum).toBe(4);
      expect(new Set([...first.messages, ...last.messages].map((m) => m.providerMessageId)).size).toBe(27);
      expect(last.messages[1]).toMatchObject({ from: recipient, to: email, senderDomainVerified: true });
      expect(Date.parse(last.cursor!)).toBe(Date.parse(seen[0].get("before")!) - 60000);
    });
    it("replays only the bounded window when pagination expires", async () => {
      const after = "2026-11-01T08:58:00.000Z",
        before = "2026-11-01T09:01:00.000Z";
      const queries: string[] = [];
      intercept = async (path) => {
        if (!path.startsWith(root + "?")) return;
        queries.push(path);
        if (path.includes("page_token")) return Response.json({}, { status: 410 });
        return Response.json({ messages: [] });
      };
      const page = await agentMailProvider.fetchSince(
        await mailbox(),
        JSON.stringify({ after, before, page: "expired" }),
      );
      expect(queries).toHaveLength(2);
      expect(queries[1]).toContain("after=" + after);
      expect(queries[1]).toContain("before=" + before);
      expect(page.messages).toEqual([]);
    });
    it.each([
      { inbox_id: "other@company.test" },
      { message_id: "other" },
      { labels: ["sent"] },
      { timestamp: "invalid" },
    ])("requires matching provider identity before storing a page (%j)", async (override) => {
      intercept = async (path) => {
        if (path.startsWith(root + "?"))
          return Response.json({ messages: [{ inbox_id: email, message_id: "i" }] });
        if (path === root + "/i") return Response.json(incoming("i", override));
      };
      expect(await syncMailbox(await mailbox())).toMatchObject({ ok: false, stored: 0 });
      expect(await mailbox()).toMatchObject({ syncCursor: null, readFailures: 1 });
    });
    it.each([
      { authentication_results: undefined },
      { authentication_results: { dmarc: "fail", dmarc_domain: "buyer.test" } },
      { authentication_results: { dmarc: "pass", dmarc_domain: "different.test" } },
      { labels: ["received", "unauthenticated"] },
      { from: recipient + ", another@buyer.test" },
    ])("ignores raw auth claims on unverified sender (%j)", async (override) => {
      intercept = async (path) => {
        if (path.startsWith(root + "?"))
          return Response.json({ messages: [{ inbox_id: email, message_id: "i" }] });
        if (path === root + "/i") return Response.json(incoming("i", override));
      };
      expect(await syncMailbox(await mailbox())).toMatchObject({ ok: true, stored: 1, handled: 1 });
      const message = await prisma.mailMessage.findFirstOrThrow({
        where: { mailboxId, providerMessageId: "i" },
      });
      expect(message).toMatchObject({ senderDomainVerified: false, needsHuman: true, intent: "other" });
      await expect(draftReplyForMessage(userId, message.id, { body: "Friday" })).rejects.toThrow(
        /sender domain/,
      );
      expect(sendCount).toBe(0);
    });
    it("keeps the checkpoint on a partial write, replays once and honors an opt-out even without DMARC", async () => {
      const old = await mailbox();
      intercept = async (path) => {
        if (path.startsWith(root + "?"))
          return Response.json({
            messages: ["a", "b"].map((message_id) => ({ message_id, inbox_id: email })),
          });
        if (path.startsWith(root + "/"))
          return Response.json(
            incoming(path.split("/").at(-1)!, {
              authentication_results: {},
              text: path.endsWith("/a") ? "Please unsubscribe me." : "Hello",
            }),
          );
      };
      const spy = vi
        .spyOn(prisma.mailMessage, "create")
        .mockRejectedValueOnce(new Error("test partial write"));
      expect(await syncMailbox(old)).toMatchObject({ ok: false, stored: 1 });
      spy.mockRestore();
      const paused = await mailbox();
      expect(paused.syncCursor).toBeNull();
      expect(await prisma.outreachSettings.findUnique({ where: { userId } })).toMatchObject({
        sendingPaused: true,
        sendingPausedReason: holdReason(mailboxId),
      });
      expect(await syncMailbox(paused)).toMatchObject({ ok: true, stored: 1 });
      const refreshed = await mailbox();
      expect(refreshed.syncCursor).toBeTruthy();
      expect(await prisma.outreachSettings.findUnique({ where: { userId } })).toMatchObject({
        sendingPaused: false,
      });
      expect(await prisma.suppression.count({ where: { userId, value: recipient, undoneAt: null } })).toBe(1);
      await syncMailbox(old);
      expect((await mailbox()).syncCursor).toBe(refreshed.syncCursor);
      expect(
        await prisma.mailMessage.count({ where: { mailboxId, providerMessageId: { in: ["a", "b"] } } }),
      ).toBe(2);
    });
    it("reserves only the last warmup slot across independent approved replies", async () => {
      const now = new Date();
      await prisma.mailbox.update({
        where: { id: mailboxId },
        data: { warmupStartedAt: now, warmupStartSends: 1, dailyCap: 40 },
      });
      const rows = await Promise.all(
        Array.from({ length: 12 }, async (_, i) => {
          const providerMessageId = "<" + i + "@inbound.test>";
          await prisma.mailMessage.create({
            data: {
              userId,
              mailboxId,
              contactId,
              fromAddr: recipient,
              toAddr: email,
              intent: "question",
              direction: "INBOUND",
              threadId,
              providerMessageId,
              senderDomainVerified: true,
              receivedAt: new Date(now.getTime() - 1000),
            },
          });
          const row = await start("REPLY",providerMessageId);
          await claimRow(userId, row.id, now);
          return row;
        }),
      );
      const reservations = await Promise.all(rows.map((row) => reserveSend(userId, row, mailboxId, now)));
      expect(reservations.filter(Boolean)).toHaveLength(1);
      expect(await sendingStatus(userId, now)).toMatchObject({ sentToday: 1, campaignRoom: 0, roomToday: 0 });
      expect(sendCount).toBe(0);
    });
    it("sends one requested reply from six competing drafts and records it once", async () => {
      const drafts = await Promise.all(Array.from({ length: 6 }, () => start()));
      const result = await Promise.all(drafts.map((d) => sendOne(userId, d.id, settings)));
      expect(result.filter((r) => r.outcome === "sent")).toHaveLength(1);
      expect(sendCount).toBe(1);
      expect(await prisma.contactEmail.count({ where: { contactId, direction: "OUTBOUND" } })).toBe(1);
      expect(
        await prisma.outboundEmail.count({
          where: { userId, status: "SENT", providerMessageId: "accepted_1" },
        }),
      ).toBe(1);
    });
    it.each(["COLD", "MANUAL", "FOLLOW_UP", "BREAKUP", "LEAD_ANSWER"] as const)(
      "refuses a %s label despite an attached message",
      async (kind) => {
        const row = await start(kind);
        const now = new Date();
        expect(await claimRow(userId, row.id, now)).toBe(true);
        expect(await reserveSend(userId, row, mailboxId, now)).toBe(false);
        expect(sendCount).toBe(0);
      },
    );
    it.each([
      "bounce",
      "unsubscribe",
      "not_interested",
      "wrong_person",
      "auto_reply",
      "ooo",
      "unknown sender domain",
      "failed sender check",
      "mismatched address",
      "different thread",
      "missing message",
      "closed",
    ])("holds a reply with %s", async (reason) => {
      if (reason === "missing message") await prisma.mailMessage.delete({ where: { id: messageId } });
      else
        await prisma.mailMessage.update({
          where: { id: messageId },
          data:
            reason === "unknown sender domain"
              ? { senderDomainVerified: null }
              : reason === "failed sender check"
                ? { senderDomainVerified: false }
                : reason === "mismatched address"
                  ? { fromAddr: "someone@buyer.test" }
                  : reason === "different thread"
                    ? { threadId: "other" }
                    : reason === "closed"
                      ? { conversationState: "closed" }
                      : { intent: reason },
        });
      const row = await start();
      expect((await sendOne(userId, row.id, settings)).outcome).toBe("held");
      expect(sendCount).toBe(0);
    });
    it.each(["paused", "suppressed", "changed connection", "uninstalled", "reassigned sender"])(
      "rechecks after a slow domain read with %s",
      async (reason) => {
        intercept = async (path) => {
          if (path !== "GET /domains/" + domain) return;
          if (reason === "paused")
            await prisma.outreachSettings.update({ where: { userId }, data: { sendingPaused: true } });
          if (reason === "suppressed")
            await prisma.suppression.create({
              data: { userId, kind: "EMAIL", value: recipient, reason: "manual" },
            });
          if (reason === "changed connection")
            await prisma.user.update({ where: { id: userId }, data: { agentMailApiKey: seal("other") } });
          if (reason === "uninstalled")
            await prisma.admetosWorkspace.update({
              where: { workspaceId: userId },
              data: { endedAt: new Date() },
            });
          if (reason === "reassigned sender")
            await prisma.mailbox.update({ where: { id: mailboxId }, data: { email: "other@test.invalid" } });
          return undefined;
        };
        expect((await sendOne(userId, (await start()).id, settings)).outcome).toBe("held");
        expect(sendCount).toBe(0);
      },
    );
    it("revokes activation while the provider is checking DNS", async () => {
      await updateMailbox(admin(), mailboxId, { status: "PAUSED" });
      intercept = async (path) => {
        if (path === "GET /domains/" + domain)
          await prisma.teamMember.updateMany({
            where: { workspaceId: userId, userId },
            data: { role: "member" },
          });
        return undefined;
      };
      await expect(
        updateMailbox(admin(), mailboxId, { status: "ACTIVE", dailyCap: 90 }),
      ).rejects.toMatchObject({ status: 403 });
      expect(await mailbox()).toMatchObject({ status: "PAUSED", dailyCap: 30, warmupStartedAt: null });
      await expect(removeMailbox(admin(), mailboxId)).rejects.toMatchObject({ status: 403 });
      expect(sendCount).toBe(0);
    });
    it("leaves existing campaigns intact on an ineligible provider", async () => {
      await expect(updateMailbox(admin(), mailboxId, { campaignIds: ["new"], dailyCap: 60 })).rejects.toThrow(
        /verified replies/,
      );
      expect(await mailbox()).toMatchObject({ dailyCap: 30, campaignIds: [] });
    });
    it("holds drafts tied to a removed sender and refuses to remove it before reconciliation", async () => {
      const active = await start(),
        other = await start();
      await claimRow(userId, active.id, new Date());
      await expect(removeMailbox(admin(), mailboxId)).rejects.toMatchObject({ status: 409 });
      await prisma.outboundEmail.update({ where: { id: active.id }, data: { status: "MAYBE_SENT" } });
      await expect(removeMailbox(admin(), mailboxId)).rejects.toMatchObject({ status: 409 });
      await prisma.outboundEmail.update({ where: { id: active.id }, data: { status: "SENT" } });
      expect(await removeMailbox(admin(), mailboxId)).toMatchObject({ removed: true });
      expect(await prisma.outboundEmail.findUnique({ where: { id: active.id } })).toMatchObject({
        status: "SENT",
      });
      expect(await prisma.outboundEmail.findUnique({ where: { id: other.id } })).toMatchObject({
        status: "HELD",
        approvedBy: null,
        approvedAt: null,
        mailboxId: null,
      });
    });
    it("cannot switch providers under an existing inbox", async () => {
      await expect(
        upsertOAuthMailbox(admin(), {
          provider: "GMAIL",
          email,
          creds: { accessToken: "lab", refreshToken: null, expiresAt: 0 },
        }),
      ).rejects.toThrow(/different provider/);
      expect((await mailbox()).provider).toBe("AGENTMAIL");
    });
    it("rechecks membership before saving the outcome of a failed test", async () => {
      intercept = async (path) => {
        if (path === "GET /domains/" + domain) {
          await prisma.teamMember.deleteMany({ where: { workspaceId: userId, userId } });
          throw Error("No provider receipt");
        }
        return undefined;
      };
      await expect(testMailbox(admin(), mailboxId)).rejects.toMatchObject({ status: 403 });
      expect((await mailbox()).status).toBe("ACTIVE");
    });

    it("does not silently resume or spend on a failed connection test", async () => {
      await updateMailbox(admin(), mailboxId, { status: "PAUSED" });
      intercept = async (path) =>
        path.startsWith("GET /inboxes/")
          ? Response.json({ email: "other@example.test", inbox_id: email })
          : undefined;
      expect((await testMailbox(admin(), mailboxId)).ok).toBe(false);
      await expect(updateMailbox(admin(), mailboxId, { status: "ACTIVE" })).rejects.toThrow();
      intercept = async () => undefined;
      expect((await testMailbox(admin(), mailboxId)).ok).toBe(true);
      expect((await mailbox()).status).toBe("PAUSED");
    });
    it("retires old sealed copies when an administrator disconnects the provider", async () => {
      const box = await prisma.mailbox.update({
        where: { id: mailboxId },
        data: { credentials: sealJson({ key: "lab_provider", inbox: email }) },
      });
      expect((await agentMailProvider.verify(box)).ok).toBe(true);
      await prisma.user.update({ where: { id: userId }, data: { agentMailApiKey: null } });
      await expect(agentMailProvider.verify(box)).rejects.toThrow(/Connect AgentMail/);
      expect(sendCount).toBe(0);
    });
    it("requires a fresh review after an approved response is edited", async () => {
      const row = await start();
      await draftReplyForMessage(userId, messageId, { body: "Can we meet at 4 pm instead?" });
      expect(await prisma.outboundEmail.findUnique({ where: { id: row.id } })).toMatchObject({
        status: "PENDING_APPROVAL",
        approvedBy: null,
        approvedAt: null,
      });
      expect((await sendOne(userId, row.id, settings)).outcome).toBe("skipped");
      expect(sendCount).toBe(0);
    });
  },
);
