/**
 * Private, signed suppression and contact continuity protocol. A clear result
 * is only Scalar's veto check. It never conveys permission to dial.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { outreachBlock, outreachHistory } from "@/lib/outreach-permissions";
import { matchesGloveBuyer } from "./glove";
import { formatUrn } from "./objects";

const org = z.string().regex(/^[a-zA-Z0-9_:-]{3,128}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const binding = z.object({
  key: z.string().min(32).max(1024),
  issuer: z.url().refine(v => v.startsWith("https://") && new URL(v).origin === v),
}).strict();
const config = z.record(org, binding);
const command = z.object({
  orgId: org,
  phone: z.string().regex(/^\+[1-9][0-9]{7,14}$/),
  phoneHash: digest,
  requestId: z.uuidv4(),
  operation: z.enum(["check", "suppress"]),
  identity: digest.optional(),
}).strict().refine(input => input.operation === "check" || !input.identity);
type Command = z.infer<typeof command>;
const maxBytes = 8192;
const DAY = 86400000;
const mac = (key: string, value: string) => createHmac("sha256", key).update(value).digest();
const headers = { "cache-control": "no-store" };
const refuse = (status: number) => new Response(null, { status, headers });

function readBindings(value: string) {
  const parsed = config.parse(JSON.parse(value));
  const keys = Object.values(parsed).map(v => v.key);
  if (new Set(keys).size !== keys.length) throw Error("Use a separate key per workspace");
  return parsed;
}

/** Every Scalar API and tool dispatches through placeContactCall. Once a
 * workspace is managed by Glove, only its consent and screening path can dial.
 * Malformed configuration fails closed. */
export async function usesGloveGate(db: PrismaClient, userId: string, raw = process.env.SCALAR_GLOVE_BINDINGS) {
  if (raw === undefined) return false;
  const mapping = await db.admetosWorkspace.findUnique({
    where: { workspaceId: userId }, select: { orgId: true },
  });
  if (!mapping) return false;
  try {
    return Object.hasOwn(readBindings(raw), mapping.orgId);
  } catch {
    return true;
  }
}

async function bounded(request: Request) {
  if (!request.body || Number(request.headers.get("content-length")) > maxBytes) return null;
  const reader = request.body.getReader();
  const buffer = new Uint8Array(maxBytes);
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (total + value.length > maxBytes) {
        await reader.cancel();
        return null;
      }
      buffer.set(value, total);
      total += value.length;
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, total));
}

async function inspect(tx: Prisma.TransactionClient, userId: string, input: Command) {
  const { phone, orgId, identity } = input;
  const number = phone.slice(1);
  const international = "00" + number;
  // Include legacy local NANP entries in vetoes and counts, never infer
  // ownership for matching a person from a partial number.
  const local = /^1\d{10}$/.test(number) ? number.slice(1) : number;
  const now = Date.now();
  const since = new Date(now - 7 * DAY);
  const day = new Date(now - DAY);
  const [counts] = await tx.$queryRaw<{ today: number; week: number }[]>`
    SELECT count(*) FILTER (WHERE stamp >= ${day})::int AS today, count(*)::int AS week
    FROM (
      SELECT coalesce(c."startedAt", c."createdAt") AS stamp
      FROM contact_calls c JOIN contacts p ON p.id=c."contactId"
      WHERE p."userId"=${userId} AND c.direction='OUTBOUND'
        AND coalesce(c."startedAt", c."createdAt") >= ${since}
        AND regexp_replace(coalesce(nullif(c."toNumber", ''),p.phone),'[^0-9]','','g')
          IN (${number}, ${international}, ${local})
      LIMIT 1000001
    ) attempts`;
  const attempts = { attempts24h: counts.today, attempts7d: counts.week };
  const blocked = { clear: false, ...attempts };
  const veto = await tx.suppression.findFirst({
    where: { userId, kind: "PHONE", value: phone, undoneAt: null }, select: { id: true },
  });
  if (veto || counts.today > 0 || counts.week >= 2) return blocked;
  const revoked = await tx.consentRecord.findFirst({
    where: { userId, phone, state: "revoked" }, select: { id: true },
  });
  if (revoked) return blocked;
  const ids = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM contacts WHERE "userId"=${userId}
      AND regexp_replace(phone,'[^0-9]','','g') IN (${number}, ${international}, ${local}) LIMIT 2`;
  if (ids.length > 1) return blocked;
  const clear = { clear: true, ...attempts };
  if (!ids.length) return clear;
  const buyer = await tx.contact.findFirst({
    where: { userId, id: ids[0].id },
    select: {
      id: true, email: true, name: true, phone: true, company: true, updatedAt: true,
      entity: { select: { userId: true, name: true } }, ...outreachHistory,
    },
  });
  if (!buyer || outreachBlock(buyer)) return blocked;
  if (buyer.email) {
    const addr = buyer.email.trim().toLowerCase();
    const emailVeto = await tx.suppression.findFirst({
      where: { userId, undoneAt: null, OR: [
        { kind: "EMAIL", value: addr }, { kind: "DOMAIN", value: addr.split("@").pop() || "" },
      ] }, select: { id: true },
    });
    if (emailVeto) return blocked;
  }
  if (!identity || !buyer.email || buyer.phone?.trim().replace(/[\s().-]/g, "") !== phone ||
      !matchesGloveBuyer(buyer, userId, orgId, identity)) return clear;
  const rows = await tx.contact.findMany({
    where: { userId, email: { equals: buyer.email.trim(), mode: "insensitive" } }, take: 2, select: { id: true },
  });
  if (rows.length !== 1 || rows[0].id !== buyer.id) return clear;
  return { ...clear, identity, contactUrn: formatUrn("contact", buyer.id) };
}

async function evaluate(db: PrismaClient, input: Command, issuer: string) {
  return db.$transaction(async tx => {
    const [bound] = await tx.$queryRaw<{ workspaceId: string }[]>`
      SELECT "workspaceId" FROM admetos_workspaces
      WHERE "orgId"=${input.orgId} AND issuer=${issuer} AND "endedAt" IS NULL FOR SHARE`;
    if (!bound) return null;
    const userId = bound.workspaceId;
    if (input.operation === "check") return inspect(tx, userId, input);
    const subject = { userId, kind: "PHONE" as const, value: input.phone };
    const fields = { reason: "opt_out", rule: "glove", undoneAt: null };
    await tx.suppression.upsert({
      where: { userId_kind_value: subject }, create: { ...subject, ...fields }, update: fields,
    });
    return { suppressed: true };
  }, { isolationLevel: "Serializable", maxWait: 800, timeout: 2400 });
}

export async function receiveGlovePhone(db: PrismaClient, request: Request, rawConfig = process.env.SCALAR_GLOVE_BINDINGS) {
  if (!rawConfig) return refuse(404);
  if (request.method !== "POST") return refuse(405);
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) return refuse(415);
  const sig = request.headers.get("x-glove-signature");
  const time = request.headers.get("x-glove-time");
  if (!sig || !digest.safeParse(sig).success || !time || !/^\d{13}$/.test(time)) return refuse(401);
  let text: string | null;
  let input: Command;
  try {
    text = await bounded(request);
    if (text === null) return refuse(413);
    input = command.parse(JSON.parse(text));
  } catch {
    return refuse(401);
  }
  try {
    const routes = readBindings(rawConfig);
    if (!Object.hasOwn(routes, input.orgId) || Math.abs(Date.now() - Number(time)) > 30000) return refuse(401);
    const { key, issuer } = routes[input.orgId];
    const expected = mac(key, "scalar-v1\nrequest\n" + time + "\n" + text);
    if (!timingSafeEqual(Buffer.from(sig, "hex"), expected)) return refuse(401);
    const decision = await evaluate(db, input, issuer);
    if (!decision) return refuse(401);
    const checkedAt = Date.now();
    const { orgId, phoneHash, requestId } = input;
    const result = { orgId, phoneHash, checkedAt, validUntil: checkedAt + 45000, ...decision };
    const body = JSON.stringify({ requestId, result });
    const signature = mac(key, "scalar-v1\nresponse\n" + requestId + "\n" + body).toString("hex");
    return new Response(body, {
      headers: { ...headers, "content-type": "application/json", "x-glove-signature": signature },
    });
  } catch {
    // No raw payloads, phone numbers, Prisma errors or credentials in response or logs.
    return refuse(503);
  }
}
