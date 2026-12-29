import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { it, expect } from "vitest";
import { prisma } from "@/lib/prisma";
import { gloveIdentity } from "@/lib/admetos/glove";
import { receiveGlovePhone, usesGloveGate } from "@/lib/admetos/glove-phone";
import { formatUrn } from "@/lib/admetos/objects";

// Exercise the actual veto queries with synthetic, reserved numbers.
// No registry or telephony service participates in this test.
it.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1")(
  "binds phone vetoes to one installation and keeps withdrawals across contact changes",
  async () => {
    const userId = randomUUID();
    const orgId = "org_" + randomUUID().replaceAll("-", "");
    const issuer = "https://accounts.example.invalid";
    const key = randomBytes(32).toString("hex");
    const config = JSON.stringify({ [orgId]: { issuer, key } });
    const phone = "+12025550188";
    const person = { name: "Lisa Harper", company: "Example Metal", email: "lisa@metal.example", phone };
    const identity = gloveIdentity(orgId, person)!;
    expect(identity).toHaveLength(64);
    const sign = (s: string) => createHmac("sha256", key).update(s).digest("hex");
    function send(operation: "check" | "suppress", who?: string, bindings = config) {
      const id = randomUUID();
      const stamp = String(Date.now());
      const body = JSON.stringify({
        orgId,
        phone,
        phoneHash: sign(phone),
        operation,
        identity: who,
        requestId: id,
      });
      const request = new Request("https://scalar.example.invalid/api/webhooks/glove", {
        method: "POST",
        body,
        headers: {
          "content-type": "application/json",
          "x-glove-time": stamp,
          "x-glove-signature": sign("scalar-v1\nrequest\n" + stamp + "\n" + body),
        },
      });
      return receiveGlovePhone(prisma, request, bindings).then(async (response) => {
        if (response.status !== 200) return { status: response.status };
        const raw = await response.text();
        expect(response.headers.get("x-glove-signature")).toBe(
          sign("scalar-v1\nresponse\n" + id + "\n" + raw),
        );
        expect(raw).not.toContain(person.email);
        expect(raw).not.toContain(phone);
        const parsed = JSON.parse(raw);
        expect(parsed.requestId).toBe(id);
        expect(parsed.result.validUntil - parsed.result.checkedAt).toBe(45000);
        return parsed.result;
      });
    }
    try {
      await prisma.user.create({ data: { id: userId, clerkId: userId, email: userId + "@example.invalid" } });
      await prisma.admetosWorkspace.create({ data: { orgId, issuer, workspaceId: userId } });
      expect(await usesGloveGate(prisma, userId, config)).toBe(true);
      const { id: contactId } = await prisma.contact.create({ data: { userId, ...person } });
      expect(await send("check", identity)).toMatchObject({
        clear: true,
        contactUrn: formatUrn("contact", contactId),
        attempts24h: 0,
        attempts7d: 0,
      });
      expect(await send("check")).not.toHaveProperty("contactUrn");
      expect(
        await send("check", gloveIdentity(orgId, { ...person, company: "Unrelated Inc" })!),
      ).not.toHaveProperty("contactUrn");
      expect(
        await send(
          "check",
          identity,
          JSON.stringify({ [orgId]: { key, issuer: "https://elsewhere.invalid" } }),
        ),
      ).toEqual({ status: 401 });
      const other = await prisma.contact.create({
        data: { userId, phone: "(202) 555-0188", name: "Second contact" },
      });
      expect(await send("check", identity)).toMatchObject({ clear: false });
      await prisma.contact.delete({ where: { id: other.id } });
      const call = await prisma.contactCall.create({
        data: { contactId, direction: "OUTBOUND", toNumber: "202-555-0188" },
      });
      expect(await send("check", identity)).toMatchObject({ clear: false, attempts24h: 1, attempts7d: 1 });
      const earlier = new Date(Date.now() - 3 * 86400000);
      await prisma.contactCall.update({ where: { id: call.id }, data: { startedAt: earlier } });
      expect(await send("check", identity)).toMatchObject({ clear: true, attempts24h: 0, attempts7d: 1 });
      await prisma.contactCall.create({
        data: { contactId, direction: "OUTBOUND", toNumber: "00 1 202 555 0188", startedAt: earlier },
      });
      expect(await send("check", identity)).toMatchObject({ clear: false, attempts24h: 0, attempts7d: 2 });
      await prisma.contactCall.deleteMany({ where: { contactId } });
      await prisma.suppression.create({
        data: { userId, kind: "DOMAIN", value: "metal.example", reason: "opt_out" },
      });
      expect(await send("check", identity)).toMatchObject({ clear: false });
      await prisma.suppression.deleteMany({ where: { userId } });
      // A message can arrive after an earlier identity or permission check.
      await prisma.contactEmail.create({
        data: { contactId, direction: "INBOUND", subject: "Re: please unsubscribe", body: "Thanks" },
      });
      expect(await send("check", identity)).toMatchObject({ clear: false });
      await prisma.contactEmail.deleteMany({ where: { contactId } });
      await prisma.contactSocialMessage.create({
        data: { contactId, direction: "INBOUND", channel: "LINKEDIN", body: "Please stop reaching out." },
      });
      expect(await send("check", identity)).toMatchObject({ clear: false });
      await prisma.contactSocialMessage.deleteMany({ where: { contactId } });
      await prisma.contactEmail.createMany({
        data: Array.from({ length: 200 }, () => ({
          contactId,
          direction: "INBOUND" as const,
          body: "Hello",
        })),
      });
      expect(await send("check", identity)).toMatchObject({ clear: true });
      await prisma.contactEmail.create({
        data: { contactId, direction: "INBOUND", body: "Thanks" },
      });
      expect(await send("check", identity)).toMatchObject({ clear: false });
      await prisma.contactEmail.deleteMany({ where: { contactId } });
      await prisma.contactSocialMessage.create({
        data: { contactId, direction: "INBOUND", channel: "LINKEDIN", body: "z".repeat(8193) },
      });
      expect(await send("check", identity)).toMatchObject({ clear: false });
      await prisma.contactSocialMessage.deleteMany({ where: { contactId } });
      await prisma.consentRecord.create({ data: { userId, phone, state: "revoked", source: "reply_stop" } });
      expect(await send("check", identity)).toMatchObject({ clear: false });
      await prisma.consentRecord.deleteMany({ where: { userId } });
      expect(await send("check", identity)).toMatchObject({ clear: true });
      for (let i = 0; i < 2; i++) expect(await send("suppress")).toMatchObject({ suppressed: true });
      expect(
        await prisma.suppression.count({ where: { userId, kind: "PHONE", value: phone, undoneAt: null } }),
      ).toBe(1);
      await prisma.contact.delete({ where: { id: contactId } });
      expect(await send("check", identity)).toMatchObject({ clear: false });
      await prisma.admetosWorkspace.update({ where: { workspaceId: userId }, data: { endedAt: new Date() } });
      expect(await send("check")).toEqual({ status: 401 });
    } finally {
      await prisma.consentRecord.deleteMany({ where: { userId } });
      await prisma.suppression.deleteMany({ where: { userId } });
      await prisma.user.deleteMany({ where: { id: userId } });
    }
  },
  30000,
);
