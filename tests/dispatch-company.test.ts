import { randomUUID } from "node:crypto";
import { describe, it, expect } from "vitest";
import { prisma } from "@/lib/prisma";
import { stopCompanyOnReply } from "@/lib/outreach/reply-handler";
import { addSuppression } from "@/lib/outreach/suppression-operations";

describe.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1")("organization-wide stop at scale", () => {
  it("covers more than 5,000 colleagues, including claims before reservation and an unknown sender with evidence only at the end", async () => {
    const size = 6207;
    const user = () =>
      prisma.user.create({ data: { clerkId: randomUUID(), email: randomUUID() + "@fixture.invalid" } });
    const [{ id: userId }, { id: other }] = await Promise.all([user(), user()]);
    try {
      const domain = "large-business.example";
      const { id: campaign } = await prisma.campaign.create({
        data: { userId, name: "Scale", status: "ACTIVE" },
      });
      await prisma.$executeRaw`INSERT INTO contacts (id,"userId",email,"updatedAt")
        SELECT ${campaign}||i::text,${userId},'team'||i::text||'@large-business.example',now()
        FROM generate_series(1,${size}::int) i`;
      await prisma.$executeRaw`INSERT INTO campaign_enrollments(id,"userId","campaignId","contactId","updatedAt")
        SELECT id,${userId},${campaign},id,now() FROM contacts WHERE "userId"=${userId}`;
      await prisma.$executeRaw`INSERT INTO outbound_emails(id,"userId","contactId","campaignId",kind,status,"toAddr",subject,body,"updatedAt")
        SELECT id||kind,${userId},id,${campaign},kind::"OutboundKind",'APPROVED',email,'Subject','Body',now()
        FROM contacts CROSS JOIN unnest(ARRAY['COLD','MANUAL']) kind WHERE "userId"=${userId}`;
      await prisma.outboundEmail.updateMany({
        where: { id: { in: [campaign + "1COLD", campaign + "2COLD"] } },
        data: { status: "SENDING", claimedAt: new Date() },
      });
      await prisma.outboundEmail.update({ where: { id: campaign + "2COLD" }, data: { sentAt: new Date() } });
      const neighbor = await prisma.contact.create({ data: { userId: other, email: "neighbor@" + domain } });
      const control = await prisma.outboundEmail.create({
        data: {
          userId: other,
          contactId: neighbor.id,
          kind: "COLD",
          toAddr: neighbor.email!,
          subject: "Control",
          body: "Unchanged",
        },
      });
      const stop = () =>
        stopCompanyOnReply(userId, { contact: null, fromAddr: "director@" + domain, ownDomains: [] });
      expect(await stop()).toEqual({ contactIds: [], stopped: 0, cancelled: 0 });
      const tail = await prisma.contact.findFirstOrThrow({ where: { userId }, orderBy: { id: "desc" } });
      await prisma.outboundEmail.create({
        data: {
          userId,
          contactId: tail.id,
          kind: "COLD",
          toAddr: tail.email!,
          subject: "Earlier",
          body: "Prior send",
          status: "SENT",
          sentAt: new Date(),
        },
      });
      const started = performance.now();
      const reply = await stop();
      const elapsed = performance.now() - started;
      expect(reply.contactIds).toHaveLength(size);
      expect(reply.stopped).toBe(size);
      expect(reply.cancelled).toBe(size - 1);
      expect(
        await prisma.outboundEmail.count({ where: { userId, status: "APPROVED", kind: "MANUAL" } }),
      ).toBe(size);
      expect(await prisma.outboundEmail.findUnique({ where: { id: campaign + "1COLD" } })).toMatchObject({
        status: "CANCELLED",
        claimedAt: null,
      });
      await prisma.campaignEnrollment.updateMany({
        where: { userId },
        data: { status: "ACTIVE", stopReason: null },
      });
      const began = performance.now();
      await addSuppression(userId, { kind: "DOMAIN", value: domain });
      const blocked = performance.now() - began;
      expect(await prisma.outboundEmail.count({ where: { userId, status: "CANCELLED" } })).toBe(2 * size - 1);
      expect(
        await prisma.campaignEnrollment.count({ where: { userId, status: "STOPPED", stopReason: "manual" } }),
      ).toBe(size);
      expect(await prisma.outboundEmail.findUnique({ where: { id: campaign + "2COLD" } })).toMatchObject({
        status: "SENDING",
      });
      expect((await prisma.outboundEmail.findUnique({ where: { id: control.id } }))?.status).toBe(
        "PENDING_APPROVAL",
      );
      if (process.env.SCALAR_MEASURE_OPERATIONS)
        console.log(
          "dispatch stops",
          size,
          "reply ms",
          Math.round(elapsed),
          "domain ms",
          Math.round(blocked),
        );
    } finally {
      await prisma.suppression.deleteMany({ where: { userId } });
      await prisma.user.deleteMany({ where: { id: { in: [userId, other] } } });
    }
  }, 45000);
});
