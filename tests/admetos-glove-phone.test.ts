import { createHmac, randomUUID } from "node:crypto";
import { expect, test, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { receiveGlovePhone, usesGloveGate } from "@/lib/admetos/glove-phone";
import { placeContactCall } from "@/lib/crm-operations";

const records = vi.hoisted(() => ({ place: vi.fn(), suppress: vi.fn(), mapping: vi.fn() }));
vi.mock("@/lib/agentphone", () => ({ placeCall: records.place }));
vi.mock("@/lib/outreach/settings", () => ({ getOutreachSettings: async () => ({ senderCountry: "US" }) }));
vi.mock("@/lib/prisma", () => ({ prisma: {
  user: { findUnique: async () => ({ agentPhoneApiKey: "key" }) },
  contact: { findUnique: async () => ({ id: "buyer", userId: "user", phone: "+12025550188" }) },
  contactEmail: { findMany: async () => [] }, contactSocialMessage: { findMany: async () => [] },
  admetosWorkspace: { findUnique: records.mapping }, suppression: { findFirst: records.suppress },
} }));
const key = randomUUID();
const orgId = "org_labs";
const issuer = "https://admetos.si";
const routes = JSON.stringify({ [orgId]: { issuer, key } });
const command = {
  orgId, phone: "+12025550100", phoneHash: "c".repeat(64), requestId: randomUUID(), operation: "suppress",
};
const sign = (text: string) => createHmac("sha256", key).update(text).digest("hex");
function request(data = {}, time = Date.now(), domain = "scalar-v1") {
  const body = JSON.stringify({ ...command, ...data });
  return new Request("https://example.test/api/webhooks/glove", {
    method: "POST", body,
    headers: { "content-type": "application/json", "x-glove-time": String(time),
      "x-glove-signature": sign(domain + "\nrequest\n" + time + "\n" + body) },
  });
}

test("off by default, rejects wrong purposes and malformed or cross-tenant commands before SQL", async () => {
  const db = { $transaction: vi.fn() } as unknown as PrismaClient;
  expect((await receiveGlovePhone(db, request(), "")).status).toBe(404);
  for (const req of [request({ orgId: "org_other" }), request({ phone: "123" }), request({ operation: "dial" }),
    request({ identity: "f".repeat(64) }), request({}, Date.now() - 30100), request({}, Date.now() + 35000),
    request({}, Date.now(), "registry-v1"), request({ customerName: "unnecessary" })]) {
    const response = await receiveGlovePhone(db, req, routes);
    expect(response.status).toBe(401);
    expect(await response.text()).toBe("");
  }
  expect((await receiveGlovePhone(db, request({ extra: "x".repeat(8300) }), routes)).status).toBe(413);
  expect((await receiveGlovePhone(db, request(), JSON.stringify({
    org_labs: { issuer, key }, org_other: { issuer, key },
  }))).status).toBe(503);
  expect(db.$transaction).not.toHaveBeenCalled();
});
test("the active binding alone chooses the target and receipts contain only a keyed identifier", async () => {
  const tx = { $queryRaw: vi.fn().mockResolvedValue([{ workspaceId: "user" }]), suppression: { upsert: vi.fn() } };
  const db = { $transaction: (body: (input: typeof tx) => unknown) => body(tx) } as unknown as PrismaClient;
  const response = await receiveGlovePhone(db, request(), routes);
  expect(response.status).toBe(200);
  const body = await response.text();
  expect(body).not.toContain(command.phone);
  expect(response.headers.get("x-glove-signature")).toBe(sign("scalar-v1\nresponse\n" + command.requestId + "\n" + body));
  expect(JSON.parse(body).result).toMatchObject({ suppressed: true, phoneHash: command.phoneHash });
  expect(tx.suppression.upsert.mock.calls[0][0]).toMatchObject({
    where: { userId_kind_value: { userId: "user", kind: "PHONE", value: command.phone } },
    update: { reason: "opt_out", undoneAt: null, rule: "glove" },
  });
  tx.$queryRaw.mockResolvedValue([]);
  expect((await receiveGlovePhone(db, request(), routes)).status).toBe(401);
  expect(tx.suppression.upsert).toHaveBeenCalledOnce();
});
test("a bound org cannot bypass screening from Scalar, including when the config breaks", async () => {
  records.mapping.mockResolvedValue({ orgId });
  const db = { admetosWorkspace: { findUnique: records.mapping } } as unknown as PrismaClient;
  expect(await usesGloveGate(db, "user", "{")).toBe(true);
  expect(await usesGloveGate(db, "user", "{}")).toBe(false);
  try {
    vi.stubEnv("SCALAR_GLOVE_BINDINGS", routes);
    await expect(placeContactCall("user", { contactId: "buyer", systemPrompt: "Call", toNumber: command.phone }))
      .rejects.toThrow("Use Glove");
  } finally { vi.unstubAllEnvs(); }
  expect(records.place).not.toHaveBeenCalled();
});
test("other accounts still respect phone suppressions on an override number", async () => {
  records.suppress.mockResolvedValue({ id: "suppressed" });
  try {
    vi.stubEnv("SCALAR_GLOVE_BINDINGS", undefined);
    await expect(placeContactCall("user", { contactId: "buyer", systemPrompt: "Call", toNumber: "(202) 555 0100" }))
      .rejects.toThrow("never-contact");
  } finally { vi.unstubAllEnvs(); }
  expect(records.suppress).toHaveBeenCalledWith(expect.objectContaining({
    where: { userId: "user", value: command.phone, kind: "PHONE", undoneAt: null },
  }));
  expect(records.place).not.toHaveBeenCalled();
});
