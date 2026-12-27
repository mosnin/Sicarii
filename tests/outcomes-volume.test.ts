// Run against an empty, disposable lab database only. Everything is
// rolled back. No provider, send, worker or model calls.
import { it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import { evidenceQuery } from "@/lib/sales/outcomes/evidence";
import { prisma } from "@/lib/prisma";
import { parse, maxSends } from "@/lib/sales/outcomes/contract";
import { collect } from "@/lib/sales/outcomes/report";

const local =
  process.env.SCALAR_LOCAL_FIXTURE === "1" &&
  process.env.POSTGRES_PRISMA_URL === "postgresql://scalar@127.0.0.1:55491/scalar_test";
const limit = Number(process.env.SCALAR_OUTCOME_VOLUME);
it.skipIf(!local || !Number.isFinite(limit))(
  "groups an entire campaign at the requested test volume",
  async () => {
    if (!Number.isInteger(limit) || limit % 10 || limit < 10 || limit > maxSends)
      throw new Error("Use a multiple of ten through 100000.");
    const mixed = process.env.SCALAR_OUTCOME_MIXED === "1";
    const userId = randomUUID(),
      mailboxId = randomUUID(),
      campaignId = randomUUID();
    const date = (days: number) => new Date(Date.now() - days * 86_400_000);
    const query = parse({
      campaignId,
      from: date(80).toISOString().slice(0, 10),
      through: date(1).toISOString().slice(0, 10),
      detail: true,
      horizonDays: 14,
      scenario: { planned: 50000, goal: 5000, comparable: true },
    });
    const done = new Error("Rollback complete");
    await expect(
      prisma.$transaction(
        async (tx) => {
          await tx.user.create({
            data: { id: userId, email: userId + "@example.test", clerkId: "test-" + userId },
          });
          await tx.mailbox.create({
            data: {
              id: mailboxId,
              userId,
              email: "sender@example.test",
              provider: "SMTP",
              credentials: "fixture",
            },
          });
          await tx.salesInboxWindow.create({ data: { mailboxId, since: date(82), through: date(1) } });
          await tx.campaign.create({ data: { id: campaignId, userId, name: "Sample" } });
          await tx.$executeRaw`INSERT INTO contacts (id,"userId",email,"updatedAt")
      SELECT 'c'||i,${userId},'person'||i||'@buyer.test',now() FROM generate_series(1,${limit}::int) i`;
          await tx.$executeRaw`INSERT INTO campaign_enrollments (id,"userId","contactId","campaignId","updatedAt")
      SELECT 'e'||i,${userId},'c'||i,${campaignId},now() FROM generate_series(1,${limit}::int) i`;
          await tx.$executeRaw`INSERT INTO outbound_emails
       (id,"userId","contactId","campaignId","enrollmentId","mailboxId",kind,status,"sentAt","toAddr",subject,body,"providerMessageId","updatedAt")
      SELECT 's'||i,${userId},'c'||i,${campaignId},'e'||i,${mailboxId},'COLD','SENT',${date(60)}::timestamp + (i%28)*interval '1 day',
        'person'||i||'@buyer.test','Hello','Fixture','<'||i||'@example.test>',now() FROM generate_series(1,${limit}::int) i`;
          await tx.$executeRaw`INSERT INTO scalar_outreach_messages
      (id,"userId","contactId","mailboxId",direction,"receivedAt","fromAddr","providerMessageId","inReplyTo",intent,"handledAt","createdAt")
      SELECT 'r'||i,${userId},'c'||i,${mailboxId},'INBOUND',${date(58)}::timestamp + (i%28)*interval '1 day',
        'person'||i||'@buyer.test','<'||i||'@buyer.test>',CASE WHEN ${mixed} AND i%20=0 THEN NULL ELSE '<'||i||'@example.test>' END,'interested',${date(20)},${date(20)}
      FROM generate_series(10,${limit}::int,10) i`;
          await tx.$executeRaw`ANALYZE outbound_emails, scalar_outreach_messages, contacts, campaign_enrollments`;
          if (process.env.SCALAR_OUTCOME_PLAN) {
            // No data, identifiers, conditions or wire parameters in the profile.
            type Cost = {
              "Node Type": string;
              "Actual Rows": number;
              "Actual Loops": number;
              "Plan Rows": number;
              "Actual Total Time": number;
              "Rows Removed by Join Filter"?: number;
              "Parent Relationship"?: string;
              "Relation Name"?: string;
              "Temp Written Blocks": number;
              Plans?: Cost[];
            };
            await tx.$executeRaw`SET LOCAL jit=off`;
            const [result] = await tx.$queryRaw<
              { "QUERY PLAN": { Plan: Cost }[] }[]
            >(Prisma.sql`EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON)
        ${evidenceQuery(userId, query, new Date())}`);
            const walk = (n: Cost, depth: number) => {
              const loops = n["Actual Loops"];
              console.info(
                "PLAN",
                " ".repeat(depth) + n["Node Type"],
                n["Relation Name"] ?? "",
                n["Plan Rows"],
                n["Actual Rows"],
                loops,
                Math.round(loops * n["Actual Total Time"]),
                n["Rows Removed by Join Filter"] ?? 0,
                n["Temp Written Blocks"],
              );
              for (const c of n.Plans ?? []) walk(c, depth + 1);
            };
            walk(result["QUERY PLAN"][0].Plan, 0);
          }
          const readings = [];
          for (const detail of [false, true, false]) {
            const start = performance.now();
            const result = await collect(tx, userId, { ...query, detail });
            const elapsed = Math.round(performance.now() - start);
            expect(result).toMatchObject({
              wins: mixed ? Math.ceil(limit / 20) : limit / 10,
              mature: limit,
              unknown: mixed ? Math.floor(limit / 20) : 0,
              observed: limit,
            });
            readings.push({ detail, elapsed, bytes: Buffer.byteLength(JSON.stringify(result)) });
          }
          console.info("Campaign outcome volume", JSON.stringify({ limit, mixed, readings }));
          if (limit === maxSends) {
            await tx.$executeRaw`INSERT INTO outbound_emails
        (id,"userId","contactId","campaignId","enrollmentId","mailboxId",kind,status,"sentAt","toAddr",subject,body,"providerMessageId","updatedAt")
        VALUES('over',${userId},'c1',${campaignId},'e1',${mailboxId},'COLD','SENT',${date(20)},'person1@buyer.test','Hello','Fixture','<extra@example.test>',now())`;
            await expect(collect(tx, userId, query)).rejects.toMatchObject({ status: 422 });
          }
          throw done;
        },
        { maxWait: 15000, timeout: 180000, isolationLevel: "RepeatableRead" },
      ),
    ).rejects.toBe(done);
  },
  205000,
);
