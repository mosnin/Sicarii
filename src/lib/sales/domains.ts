import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import type { Caller } from "./work";
import { isSecretBoxConfigured, sealJson, open } from "@/lib/outreach/secret-box";
import { createDomain, createInbox, getDomain, verifyDomain } from "./agentmail-api";

export const domain = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/);
export const request = z.object({
  domain,
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9_-]{0,48}$/),
});
const fields = { id: true, domain: true, address: true, state: true, maxCents: true, updatedAt: true } as const;

export function requestDomain(c: Caller, input: z.infer<typeof request>) {
  const address = input.username + "@" + input.domain;
  return prisma.salesDomain.upsert({
    where: { userId_address: { userId: c.userId, address } },
    create: { userId: c.userId, domain: input.domain, address, requestedBy: c.actor },
    update: {},
    select: fields,
  });
}

export function domains(c: Caller) {
  return prisma.salesDomain.findMany({
    where: { userId: c.userId },
    select: fields,
    take: 50,
    orderBy: { updatedAt: "desc" },
  });
}

// A deployment registrar credential belongs to ONE explicitly bound workspace.
// Other workspaces can still connect domains they already control.
async function registrar(c: Caller, route: string, body: object) {
  const { SCALAR_REGISTRAR_WORKSPACE, SCALAR_REGISTRAR_TOKEN, SCALAR_REGISTRAR_ACCOUNT } = process.env;
  if (!SCALAR_REGISTRAR_ACCOUNT || !SCALAR_REGISTRAR_TOKEN || c.userId !== SCALAR_REGISTRAR_WORKSPACE)
    throw new OpError("Registrar unavailable for this workspace. Use a domain you own.", 409);
  const r = await fetch(
    "https://api.cloudflare.com/client/v4/accounts/" +
      encodeURIComponent(SCALAR_REGISTRAR_ACCOUNT) +
      "/registrar/" +
      route,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + SCALAR_REGISTRAR_TOKEN },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    },
  );
  if (!r.ok || r.status === 204)
    throw new OpError("Confirm registration state in Cloudflare before any retry.", 409);
  const data = await r.json();
  if (!data.success || !data.result) throw new OpError("Registrar did not confirm the request.", 409);
  return data.result;
}
async function get(c: Caller, id: string) {
  const row = await prisma.salesDomain.findFirst({ where: { id, userId: c.userId } });
  if (!row) throw new OpError("Request not found.", 404);
  return row;
}
export async function quote(c: Caller, id: string) {
  const row = await get(c, id);
  const d = (await registrar(c, "domain-check", { domains: [row.domain] })).domains?.[0];
  const price = d?.pricing?.registration_cost;
  if (
    d?.name !== row.domain ||
    !d.registrable ||
    d.tier !== "standard" ||
    d.pricing?.currency !== "USD" ||
    !/^\d+(\.\d{1,2})?$/.test(price)
  )
    throw new OpError("No standard USD quote available.", 409);
  return { domain: row.domain, cents: Math.round(Number(price) * 100) };
}
const purchase = z.object({ id: z.string().uuid(), domain, cents: z.number().int().min(1).max(10000) });
export { purchase };
export async function buy(c: Caller, input: z.infer<typeof purchase>) {
  const { id, domain, cents } = input;
  const current = await quote(c, id);
  if (current.domain !== domain || current.cents !== cents) throw new OpError("Quote changed. Review again.", 409);
  // Claim before external I/O. A lost receipt requires manual reconciliation.
  const claim = await prisma.salesDomain.updateMany({
    where: { id, userId: c.userId, state: "requested" },
    data: { state: "registering", approvedBy: c.actor, maxCents: cents },
  });
  if (!claim.count) throw new OpError("Review existing registration.", 409);
  const result = await registrar(c, "registrations", {
    domain_name: domain,
    years: 1,
    auto_renew: false,
    acknowledgements: { fees: { currency: "USD", registration_fee: cents / 100 } },
  });
  await prisma.salesDomain.update({
    where: { id },
    data: {
      state: "check_registration",
      receipt: JSON.stringify({ domain, operation: result.id ?? result.operation_id ?? null }),
    },
  });
  return { state: "check_registration" };
}

async function mailKey(c: Caller) {
  if (!isSecretBoxConfigured()) throw new OpError("Configure mailbox encryption first.", 409);
  const user = await prisma.user.findUnique({ where: { id: c.userId }, select: { agentMailApiKey: true } });
  const value = user?.agentMailApiKey;
  if (!value) throw new OpError("Connect AgentMail under Settings, Connections.", 409);
  return value.startsWith("v1:") ? open(value) : value;
}

// Human authorizes exactly this address and controls DNS at their registrar.
export async function approveMailbox(c: Caller, id: string) {
  const row = await get(c, id);
  if (!["requested", "check_registration", "registering", "dns"].includes(row.state))
    throw new OpError("Mailbox already approved.", 409);
  const key = await mailKey(c);
  const data = row.state === "dns" ? await verifyDomain(key, row.domain) : await createDomain(key, row.domain);
  if (data.domain !== row.domain) throw new OpError("Domain identity mismatch.", 409);
  const state = data.status === "VERIFIED" ? "approved" : "dns";
  const update = await prisma.salesDomain.updateMany({
    where: { id, userId: c.userId, state: row.state },
    data: { approvedBy: c.actor, state },
  });
  if (!update.count) throw new OpError("Request changed. Refresh.", 409);
  return { state, records: data.records };
}

export async function provision(c: Caller, id: string) {
  const row = await get(c, id);
  if (row.state === "connected") return { state: row.state };
  if (row.state !== "approved" || !row.approvedBy)
    throw new OpError("An admin must authorize this address and verify DNS.", 409);
  const key = await mailKey(c);
  const verified = await getDomain(key, row.domain);
  if (verified.status !== "VERIFIED" || verified.domain !== row.domain)
    throw new OpError("Domain is not verified.", 409);
  const box = await createInbox(key, {
    domain: row.domain,
    username: row.address.split("@")[0],
    clientId: row.id,
  });
  if (!box.inboxId || box.email.toLowerCase() !== row.address) throw new OpError("Inbox identity mismatch.", 409);
  await prisma.$transaction(async (tx) => {
    await tx.mailbox.create({
      data: {
        userId: c.userId,
        email: row.address,
        provider: "AGENTMAIL",
        credentials: sealJson({ key, inbox: box.inboxId }),
        status: "PAUSED",
        statusReason: "Review sender identity and DNS before activation.",
        warmupStartedAt: null,
      },
    });
    await tx.salesDomain.update({ where: { id }, data: { state: "connected" } });
  });
  return { state: "connected", status: "PAUSED" };
}
