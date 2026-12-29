import { createRequire } from "node:module";
import { resolve } from "node:path";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { it, expect } from "vitest";
import { prisma } from "@/lib/prisma";
import { gloveIdentity } from "@/lib/admetos/glove";
import { receiveGlovePhone } from "@/lib/admetos/glove-phone";
import { formatUrn } from "@/lib/admetos/objects";

const source = process.env.SCALAR_GLOVE_SOURCE;
const secret = () => randomBytes(32).toString("hex");
const mac = (key: string, input: string) => createHmac("sha256", key).update(input).digest("hex");
const registry = "https://registry.example.test/clear";
const endpoint = "https://www.tryscalar.xyz/api/webhooks/glove";

// The worker runs in an isolated workerd instance. Intercept *every*
// outbound request before dispatch. The public URL is part of Glove's
// contract and resolves here only to Scalar's in-process request handler.
it.skipIf(!source || process.env.SCALAR_LOCAL_FIXTURE !== "1")(
  "Glove's actual SQLite Durable Object and Scalar honor the same phone withdrawal",
  async () => {
    const root = resolve(source!, "workers");
    const { Miniflare, convertV4MiniflareOptions } = createRequire(resolve(root, "package.json"))(
      "miniflare",
    );
    const userId = randomUUID();
    const orgId = "org_" + randomUUID().replaceAll("-", "");
    const workspaceId = "glove_test";
    const issuer = "https://accounts.example.invalid";
    const keys = {
      registry: secret(),
      scalar: secret(),
      screen: secret(),
      state: secret(),
      numbers: secret(),
    };
    const policy = {
      seller: "Test team",
      timezone: "America/New_York",
      jurisdiction: "US-FL-EAST",
      registry: "US-DNC",
      policyVersion: "v1",
    };
    const routes = {
      version: 1,
      workspaces: {
        [orgId]: {
          workspaceId,
          seller: policy.seller,
          scalar: { url: endpoint, key: keys.scalar },
          regions: {
            [policy.jurisdiction]: {
              timezone: policy.timezone,
              registry: policy.registry,
              version: policy.policyVersion,
              expiresAt: Date.now() + 3600000,
              provider: { url: registry, key: keys.registry },
            },
          },
        },
      },
    };
    const bindings = JSON.stringify({ [orgId]: { issuer, key: keys.scalar } });
    let scalarCalls = 0,
      registryCalls = 0,
      interrupted = false;
    const observedErrors: string[] = [];
    async function outbound(req: Request) {
      const text = await req.text();
      const data = JSON.parse(text);
      if (req.url === endpoint) {
        scalarCalls++;
        if (interrupted) return new Response(null, { status: 503 });
        if (data.seller || data.jurisdiction) observedErrors.push("Unnecessary routing metadata");
        return receiveGlovePhone(
          prisma,
          new Request(endpoint, { method: "POST", body: text, headers: [...req.headers] }),
          bindings,
        );
      }
      if (
        req.url !== registry ||
        data.identity ||
        data.operation !== "check" ||
        req.headers.get("x-glove-signature") !==
          mac(keys.registry, "registry-v1\nrequest\n" + req.headers.get("x-glove-time") + "\n" + text)
      ) {
        observedErrors.push("Unexpected registry dispatch");
        return new Response(null, { status: 400 });
      }
      registryCalls++;
      const now = Date.now();
      const body = JSON.stringify({
        requestId: data.requestId,
        result: {
          ...policy,
          orgId,
          phoneHash: data.phoneHash,
          checkedAt: now,
          validUntil: now + 120000,
          reference: "fixture",
          registryAsOf: now - 5000,
          registryClear: true,
          reassignedClear: true,
          lineVerified: true,
          locationVerified: true,
          holidayClear: true,
          localClear: true,
          crossPlatformClear: true,
          externalAttempts24h: 0,
          externalAttempts7d: 0,
        },
      });
      return new Response(body, {
        headers: {
          "content-type": "application/json",
          "x-glove-signature": mac(keys.registry, "registry-v1\nresponse\n" + data.requestId + "\n" + body),
        },
      });
    }
    const worker = new Miniflare(
      convertV4MiniflareOptions({
        host: "127.0.0.1",
        port: 0,
        workers: [
          {
            name: "phone-gate",
            modules: true,
            scriptPath: resolve(root, "phone-gate/src/index.mjs"),
            modulesRoot: root,
            compatibilityDate: "2026-06-01",
            compatibilityFlags: ["nodejs_compat"],
            durableObjects: { GATES: { className: "PhoneGate", useSQLite: true } },
            bindings: {
              GLOVE_SCREENING_STATE_KEY: keys.state,
              GLOVE_SCREENING_KEY: keys.screen,
              GLOVE_SCREENING_ROUTES: JSON.stringify(routes),
            },
            outboundService: outbound,
          },
        ],
      }),
    ) as {
      dispatchFetch: (url: string, init: RequestInit) => Promise<Response>;
      dispose: () => Promise<void>;
    };
    async function invoke(op: "suppress" | "check", phone: string, identity?: string) {
      const requestId = randomUUID();
      const common = { orgId, workspaceId, requestId, phone, phoneHash: mac(keys.numbers, phone) };
      const body = JSON.stringify(
        op === "check"
          ? { ...common, ...policy, version: 1, verifiedAt: Date.now() - 5000, identity }
          : common,
      );
      const stamp = String(Date.now());
      const response = await worker.dispatchFetch("https://local.test/v1/" + op, {
        method: "POST",
        body,
        headers: {
          "content-type": "application/json",
          "x-glove-time": stamp,
          "x-glove-signature": mac(
            keys.screen,
            (op === "check" ? "request" : "suppress") + "\n" + stamp + "\n" + body,
          ),
        },
      });
      const raw = await response.text();
      if (!response.ok) return { status: response.status };
      expect(raw).not.toContain(phone);
      expect(response.headers.get("x-glove-signature")).toBe(
        mac(keys.screen, "response\n" + requestId + "\n" + raw),
      );
      return { status: 200, result: JSON.parse(raw).result };
    }
    const person = {
      name: "Howard Lee",
      company: "Riverton Hardware",
      email: "howard@riverton.example",
      phone: "+12025550164",
    };
    try {
      await prisma.user.create({ data: { id: userId, clerkId: userId, email: userId + "@example.invalid" } });
      await prisma.admetosWorkspace.create({ data: { issuer, orgId, workspaceId: userId } });
      const buyer = await prisma.contact.create({ data: { userId, ...person } });
      const identity = gloveIdentity(orgId, person)!;
      const race = await Promise.all(
        Array.from({ length: 6 }, () => invoke("check", person.phone, identity)),
      );
      expect(race.filter((r) => r.status === 409)).toHaveLength(5);
      expect(race.find((r) => r.status === 200)).toMatchObject({
        result: { contactUrn: formatUrn("contact", buyer.id), crossPlatformClear: true },
      });
      expect([registryCalls, scalarCalls]).toEqual([1, 1]);
      // If the supplier is unavailable, the durable withdrawal takes effect
      // immediately. Retrying the same operation delivers the remaining stop.
      interrupted = true;
      expect((await invoke("suppress", person.phone)).status).toBe(503);
      expect((await invoke("check", person.phone, identity)).status).toBe(409);
      interrupted = false;
      expect(await invoke("suppress", person.phone)).toMatchObject({
        status: 200,
        result: { suppressed: true },
      });
      expect((await invoke("check", person.phone, identity)).status).toBe(409);
      expect([registryCalls, scalarCalls]).toEqual([1, 3]);
      const other = "+12025550165";
      await prisma.suppression.create({ data: { userId, value: other, kind: "PHONE", reason: "opt_out" } });
      expect(await invoke("check", other)).toMatchObject({
        status: 200,
        result: { crossPlatformClear: false },
      });
      expect(await prisma.suppression.count({ where: { userId, kind: "PHONE", undoneAt: null } })).toBe(2);
      expect(await prisma.contactCall.count({ where: { contactId: buyer.id } })).toBe(0);
      expect(observedErrors).toEqual([]);
    } finally {
      await worker.dispose();
      await prisma.suppression.deleteMany({ where: { userId } });
      await prisma.user.deleteMany({ where: { id: userId } });
    }
  },
  60000,
);
