// Dedicated disposable PostgreSQL fixture. Nothing is sent to an inbox.
import { it, expect, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { loadWorkspaceAnalytics, compactReport } from "@/lib/analytics";
import { getNumbers } from "@/lib/channels/numbers";

const allowed =
  process.env.SCALAR_LOCAL_FIXTURE === "1" &&
  process.env.POSTGRES_PRISMA_URL === "postgresql://scalar@127.0.0.1:55492/scalar_test";
const n = Number(process.env.SCALAR_ANALYTICS_VOLUME);
it.skipIf(!allowed || !Number.isFinite(n))(
  "checks a workspace across 100 inboxes and campaigns under the shared report deadline",
  async () => {
    if (!Number.isInteger(n) || n < 1000 || n > 100000 || n % 1000 !== 0)
      throw Error("Use complete groups of 1,000.");
    const userId = randomUUID(),
      issuer = "https://accounts.example.test";
    const who = { userId, actor: "human:" + userId };
    vi.stubEnv("ADMETOS_ISSUER", issuer);
    const day = (k: number) => new Date(Date.now() - k * 86400000);
    const date = (k: number) => day(k).toISOString().slice(0, 10);
    const window = new URLSearchParams({ from: date(89), to: date(0) });
    try {
      await prisma.$transaction(
        async (tx) => {
          await tx.user.create({
            data: { id: userId, clerkId: "test-" + userId, email: userId + "@example.test" },
          });
          await tx.admetosWorkspace.create({
            data: { workspaceId: userId, issuer, orgId: "org_" + randomUUID().replaceAll("-", "") },
          });
          await tx.teamMember.create({ data: { userId, workspaceId: userId, role: "admin" } });
          await tx.mailbox.createMany({
            data: Array.from({ length: 100 }, (_, i) => ({
              id: userId + "-m" + i,
              userId,
              email: "inbox" + i + "@sender.test",
              provider: "SMTP" as const,
              credentials: "fixture",
            })),
          });
          await tx.salesInboxWindow.createMany({
            data: Array.from({ length: 100 }, (_, i) => ({
              mailboxId: userId + "-m" + i,
              since: day(90),
              through: day(0),
            })),
          });
          await tx.campaign.createMany({
            data: Array.from({ length: 100 }, (_, i) => ({
              id: userId + "-p" + i,
              userId,
              name: "Group " + i,
            })),
          });
          await tx.$executeRaw`INSERT INTO contacts (id,"userId",email,"updatedAt")
       SELECT ${userId}||'-c'||i,${userId},'person'||i||'@buyer.test',now() FROM generate_series(1,${n}::int)i`;
          await tx.$executeRaw`INSERT INTO campaign_enrollments (id,"userId","campaignId","contactId","updatedAt")
       SELECT ${userId}||'-e'||i,${userId},${userId}||'-p'||(i%100),${userId}||'-c'||i,now()
       FROM generate_series(1,${n}::int)i`;
          await tx.$executeRaw`INSERT INTO outbound_emails
       (id,"userId","contactId","campaignId","enrollmentId","mailboxId",kind,status,"sentAt","toAddr",subject,body,"providerMessageId","updatedAt")
       SELECT ${userId}||'-s'||i,${userId},${userId}||'-c'||i,${userId}||'-p'||(i%100),${userId}||'-e'||i,
         ${userId}||'-m'||((i/10)%100),'COLD','SENT',${day(60)}::timestamp+(i%28)*interval '1 day',
         'person'||i||'@buyer.test','Hello','Fixture','<'||i||'@sender.test>',now()
         FROM generate_series(1,${n}::int)i`;
          await tx.$executeRaw`INSERT INTO scalar_outreach_messages
       (id,"userId","contactId","mailboxId",direction,"receivedAt","fromAddr","providerMessageId","inReplyTo",intent,"handledAt","createdAt")
       SELECT ${userId}||'-r'||i,${userId},${userId}||'-c'||i,${userId}||'-m'||((i/10)%100),'INBOUND',
         ${day(58)}::timestamp+(i%28)*interval '1 day','person'||i||'@buyer.test','<'||i||'@buyer.test>',
         CASE WHEN i%20=0 THEN NULL ELSE '<'||i||'@sender.test>' END,'interested',${day(20)},${day(20)}
         FROM generate_series(10,${n}::int,10)i`;
          await tx.$executeRaw`ANALYZE contacts,campaigns,campaign_enrollments,outbound_emails,scalar_outreach_mailboxes,scalar_outreach_messages`;
        },
        { timeout: 160000 },
      );
      const start = performance.now();
      const report = await loadWorkspaceAnalytics(who, window);
      const comparisonMs = Math.round(performance.now() - start);
      expect(report.cohort).toMatchObject({
        eligible: n,
        replies: n / 20,
        unknown: n / 20,
        pending: 0,
        possible: { minimum: n / 20, maximum: n / 10, denominator: n },
      });
      const metrics = compactReport(report, false);
      expect(metrics.metrics.sent).toEqual([n, 0]);
      expect(metrics.metrics.replies).toEqual([n / 10, 0]);
      const begin = performance.now();
      const activity = await getNumbers(who, { from: day(90), to: day(0) });
      const activityMs = Math.round(performance.now() - begin);
      expect(activity.totals).toMatchObject({ emailed: n, replied: n / 10 });
      for (const rows of [activity.byCampaign, activity.byMailbox]) {
        expect(rows).toHaveLength(100);
        expect(rows.reduce((a, b) => a + b.emailed, 0)).toBe(n);
        expect(rows.reduce((a, b) => a + b.replied, 0)).toBe(n / 10);
      }
      const bytes = (o: unknown) => Buffer.byteLength(JSON.stringify(o));
      // Repeat the report under the same budget. A fresh timestamp may change,
      // while the underlying events, counts and observed range must agree.
      const repeatMs: number[] = [];
      for (let i = 0; i < 2; i++) {
        const started = performance.now();
        const repeated = await loadWorkspaceAnalytics(who, window);
        repeatMs.push(Math.round(performance.now() - started));
        expect(repeated.cohort).toEqual(report.cohort);
        expect(compactReport(repeated, false).metrics).toEqual(metrics.metrics);
      }
      let aboveLimit: number | undefined;
      if (n === 100000) {
        await prisma.outboundEmail.create({
          data: {
            userId,
            contactId: userId + "-c1",
            campaignId: userId + "-p1",
            mailboxId: userId + "-m0",
            kind: "COLD",
            status: "SENT",
            toAddr: "person1@buyer.test",
            subject: "Follow-up",
            body: "Fixture",
            sentAt: day(5),
            providerMessageId: "<extra@sender.test>",
            enrollmentId: null,
            step: 1,
          },
        });
        const large = await loadWorkspaceAnalytics(who, window);
        expect(large.cohort).toMatchObject({ state: "over_limit", accepted: 100001 });
        aboveLimit = large.metrics.find((m) => m.id === "sent")?.value;
        expect(aboveLimit).toBe(100001);
      }
      console.info(
        "WORKSPACE_VOLUME",
        JSON.stringify({
          n,
          comparisonMs,
          repeatMs,
          activityMs,
          bytes: bytes(report),
          compact: bytes(metrics),
          aboveLimit,
        }),
      );
    } finally {
      vi.unstubAllEnvs();
      await prisma.user.deleteMany({ where: { id: userId } });
    }
  },
  255000,
);
