import { fork } from "node:child_process";
import { once } from "node:events";
import { randomBytes, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { it, expect } from "vitest";
import { prisma } from "@/lib/prisma";
import { secretAad, sealSecret, signWebhook } from "@/lib/admetos/bus";
import { receiveDelivery } from "@/lib/admetos/inbound";

const producer = process.env.SCALAR_GLOVE_SOURCE;
it.skipIf(process.env.SCALAR_LOCAL_FIXTURE !== "1" || !producer)(
  "uses a Glove share and returns a Scalar contact before accepting a canceled demo",
  async () => {
    const worker = fork(resolve("scripts/admetos-lab/glove.mjs"), [], {
      cwd: producer,
      execArgv: ["--import", "tsx"],
      env: { NODE_ENV: "test", PATH: process.env.PATH, SCALAR_GLOVE_FIXTURE: "1", DO_NOT_TRACK: "1" },
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    const ended = once(worker, "exit");
    const next = async () =>
      Promise.race([
        once(worker, "message").then(([row]) => row),
        ended.then(([code]) => {
          throw new Error("Glove fixture stopped " + code);
        }),
      ]);
    const userId = randomUUID();
    let orgId = "";
    try {
      const init = await next();
      orgId = init.orgId;
      const { issuer, lead } = init;
      const secretKey = randomBytes(32);
      const cfg = {
        issuer,
        eventsUrl: "https://bus.invalid",
        clientId: "test",
        clientSecret: "local",
        secretKey,
      };
      const subscriptionId = randomUUID();
      const secret = randomBytes(32).toString("hex");
      await prisma.user.create({ data: { id: userId, clerkId: userId, email: userId + "@example.invalid" } });
      await prisma.admetosWorkspace.create({ data: { orgId, issuer, workspaceId: userId } });
      await prisma.admetosSubscription.create({
        data: {
          orgId,
          subscriptionId,
          filter: "com.admetos.glove.crm.activity",
          endpoint: "https://scalar.invalid/hook",
          sealedSecret: sealSecret(secretKey, secret, secretAad(orgId, subscriptionId)),
        },
      });
      const send = (event: unknown) => {
        const body = JSON.stringify(event);
        return receiveDelivery(prisma, cfg, body, signWebhook(secret, body));
      };
      expect(await send(lead)).toEqual({ status: 200, result: "created" });
      expect(await send(lead)).toEqual({ status: 200, result: "duplicate" });
      const contact = await prisma.contact.findFirstOrThrow({ where: { userId } });
      expect(contact.name).toBe("Zoë Law");
      expect(contact.company).toBe("Monument Ltd");
      expect(contact.phone).toBeFalsy();
      const outbox = await prisma.admetosOutbox.findFirstOrThrow({ where: { orgId } });
      const pending = next();
      worker.send({ ...(outbox.envelope as object), subjectseq: 1 });
      const { scheduled, rescheduled, canceled } = await pending;
      expect([scheduled, rescheduled, canceled].map((e) => e.data.revision)).toEqual(["1", "3", "4"]);
      expect(await send(canceled)).toEqual({ status: 200, result: "recorded" });
      expect(await send(canceled)).toEqual({ status: 200, result: "duplicate" });
      for (const late of [scheduled, rescheduled])
        expect(await send(late)).toEqual({ status: 200, result: "ignored" });
      expect(
        (await prisma.activity.findMany({ where: { userId, actorLabel: "Glove" } })).map((v) => v.body),
      ).toEqual([expect.stringContaining("demo canceled")]);
      expect(await prisma.contact.count({ where: { userId } })).toBe(1);
      expect(await prisma.outboundEmail.count({ where: { userId } })).toBe(0);
      expect((await ended)[0]).toBe(0);
    } finally {
      if (worker.connected) worker.kill();
      if (orgId) {
        await prisma.admetosOutbox.deleteMany({ where: { orgId } });
        await prisma.admetosSubscription.deleteMany({ where: { orgId } });
        await prisma.admetosInboundEvent.deleteMany({ where: { orgId } });
      }
      await prisma.user.deleteMany({ where: { id: userId } });
    }
  },
  60000,
);
