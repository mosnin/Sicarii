import { OpError } from "@/lib/op-error";
import { sealJson } from "@/lib/outreach/secret-box";
import type { Caller } from "./work";
import { authorizedOrg } from "./research-ledger";
import { connection } from "./agentmail-account";
import { type Tx, type Order, transact, transition, changed, validPurchase } from "./domain-store";
import {
  type AgentMailDomain,
  type AgentMailInbox,
  AgentMailError,
  createDomain,
  getDomain,
  verifyDomain,
  getInbox,
  createInbox,
} from "./agentmail-api";

const day = 86400000;
const providerChanged = () =>
  new OpError("AgentMail connection changed. Have an admin verify the address again.", 409);
const pending = () =>
  new OpError(
    "Inbox creation is unconfirmed. An admin can check the same address without ordering it again.",
    409,
  );

export function verifyIdentity(record: AgentMailDomain, domain: string, id?: string | null) {
  if (record.domain.toLowerCase() !== domain || !record.domainId || (id && id !== record.domainId))
    throw new OpError("Domain identity mismatch.", 409);
  if (record.inboundEnabled !== true || record.feedbackEnabled !== true)
    throw new OpError("This domain needs incoming mail and delivery feedback enabled in AgentMail.", 409);
  const apex = record.records.some(
    (r) => r.type === "MX" && ["@", domain].includes(r.name.toLowerCase().replace(/\.$/, "")),
  );
  return (
    record.status === "VERIFIED" &&
    apex &&
    record.records.every((r) => r.status === "VALID" && !!r.name && !!r.value)
  );
}

async function domainCheck(c: Caller, id: string, authorize: boolean) {
  const initial = await transact(c, id, true, async (tx, row) => {
    if (!["requested", "registered", "dns", "approved"].includes(row.state))
      throw new OpError("Complete registration or review the existing inbox first.", 409);
    await validPurchase(tx, c, row.domain);
    const { key, tag } = await connection(tx, c.userId);
    if (!authorize && !["dns", "approved"].includes(row.state)) throw changed();
    // Committing owned-domain setup blocks a simultaneous registrar purchase,
    // including one against another address on this domain.
    const reserved =
      authorize && ["requested", "registered"].includes(row.state)
        ? await transition(tx, c, row, "setup", { state: "dns" })
        : row;
    return { row: reserved, key, tag };
  });
  const { row, key, tag } = initial;
  const providerId = row.providerKeyTag === tag ? row.providerDomainId : null;
  const provider = !authorize
    ? await getDomain(key, providerId ?? row.domain)
    : providerId
      ? await verifyDomain(key, providerId)
      : await createDomain(key, row.domain);
  const verified = verifyIdentity(provider, row.domain, providerId);
  return transact(c, id, true, async (tx, fresh) => {
    if (fresh.revision !== row.revision) throw changed();
    if ((await connection(tx, c.userId)).tag !== tag) throw providerChanged();
    await validPurchase(tx, c, row.domain);
    const saved = authorize
      ? await transition(tx, c, fresh, verified ? "authorize" : "dns", {
          state: verified ? "approved" : "dns",
          approvedBy: verified ? c.actor : null,
          approvedUntil: verified ? new Date(Date.now() + day) : null,
          providerDomainId: provider.domainId,
          providerKeyTag: tag,
        })
      : fresh;
    return {
      id,
      state: saved.state,
      revision: saved.revision,
      verified,
      records: provider.records,
      approvedUntil: saved.approvedUntil,
    };
  });
}

// Approval is for one address, one provider connection and one day.
export const approveMailbox = (c: Caller, id: string) => domainCheck(c, id, true);
export const dnsRecords = (c: Caller, id: string) => domainCheck(c, id, false);

export async function withdrawApproval(c: Caller, id: string) {
  return transact(c, id, true, async (tx, row) => {
    if (row.state !== "approved") throw changed();
    const saved = await transition(tx, c, row, "withdraw", {
      state: "dns",
      approvedBy: null,
      approvedUntil: null,
    });
    return { id, state: saved.state };
  });
}

async function checkApproval(tx: Tx, c: Caller, row: Order) {
  if (!row.approvedBy || !row.approvedUntil || row.approvedUntil <= new Date() || !row.providerDomainId)
    throw new OpError("An admin must authorize this address and verify DNS.", 409);
  await authorizedOrg(tx, { userId: c.userId, actor: row.approvedBy }, true);
  await validPurchase(tx, c, row.domain);
  const { key, tag } = await connection(tx, c.userId);
  if (tag !== row.providerKeyTag) throw providerChanged();
  return { key, tag };
}

async function checkUnique(tx: Tx, c: Caller, row: Order) {
  if (
    await tx.mailbox.findUnique({
      where: { userId_email: { userId: c.userId, email: row.address } },
      select: { id: true },
    })
  )
    throw new OpError("An inbox already uses this address. Review it under Settings.", 409);
}

function validateInbox(box: AgentMailInbox, row: Order) {
  if (
    !box.inboxId ||
    box.email.toLowerCase() !== row.address ||
    box.clientId !== row.id ||
    (box.status && box.status.toLowerCase() !== "active")
  )
    throw new OpError("Inbox identity or status mismatch. Check the original request in AgentMail.", 409);
}

async function connect(c: Caller, claim: Order, box: AgentMailInbox, recovery: boolean) {
  validateInbox(box, claim);
  return transact(c, claim.id, recovery || c.actor.startsWith("human:"), async (tx, row) => {
    if (row.revision !== claim.revision || row.state !== "provisioning") throw changed();
    if (recovery) {
      // Reconciliation by a current admin may finish an earlier provisioning
      // attempt even if its original approver or agent has since left.
      if ((await connection(tx, c.userId)).tag !== claim.providerKeyTag) throw providerChanged();
      await validPurchase(tx, c, row.domain);
    } else await checkApproval(tx, c, row);
    await checkUnique(tx, c, row);
    await tx.mailbox.create({
      data: {
        userId: c.userId,
        email: row.address,
        provider: "AGENTMAIL",
        credentials: sealJson({ inbox: box.inboxId, requestId: row.id, domainId: row.providerDomainId }),
        status: "PAUSED",
        statusReason: "Review sender identity and DNS before activation.",
        warmupStartedAt: null,
      },
    });
    await transition(tx, c, row, recovery ? "reconcile" : "connected", {
      state: "connected",
      approvedUntil: null,
    });
    return { state: "connected", status: "PAUSED" };
  });
}

export async function provision(c: Caller, id: string) {
  const admin = c.actor.startsWith("human:");
  const start = await transact(c, id, admin, async (tx, row) => {
    if (row.state === "connected") {
      const existing = await tx.mailbox.findUnique({
        where: { userId_email: { userId: c.userId, email: row.address } },
        select: { provider: true, status: true },
      });
      if (existing?.provider !== "AGENTMAIL")
        throw new OpError("Inbox no longer connected. Ask an admin to review this request.", 409);
      return { prior: { state: "connected", status: existing.status } } as const;
    }
    if (row.state === "provisioning") throw pending();
    if (row.state !== "approved")
      throw new OpError("An admin must authorize this address and verify DNS.", 409);
    await checkUnique(tx, c, row);
    const { key } = await checkApproval(tx, c, row);
    return { row, key } as const;
  });
  if (start.prior) return start.prior;
  const { key, row } = start;
  const provider = await getDomain(key, row.providerDomainId!);
  if (!verifyIdentity(provider, row.domain, row.providerDomainId))
    throw new OpError("Domain needs verification. Check the DNS records.", 409);
  const claim = await transact(c, id, admin, async (tx, fresh) => {
    if (fresh.revision !== row.revision || fresh.state !== "approved") throw changed();
    await checkApproval(tx, c, fresh);
    await checkUnique(tx, c, fresh);
    return transition(tx, c, fresh, "provision", { state: "provisioning", provisionStartedAt: new Date() });
  });
  let box: AgentMailInbox;
  try {
    box = await createInbox(key, {
      domain: row.domain,
      username: row.address.split("@")[0],
      clientId: row.id,
    });
  } catch {
    throw pending();
  }
  return connect(c, claim, box, false);
}

// A missing client response never permits a blind second POST. Look up
// the actual address with the current workspace connection and match its ID.
export async function reconcileInbox(c: Caller, id: string) {
  const { row, key, tag } = await transact(c, id, true, async (tx, row) => {
    if (row.state !== "provisioning" && row.state !== "connected") throw changed();
    await validPurchase(tx, c, row.domain);
    await checkUnique(tx, c, row);
    return { row, ...(await connection(tx, c.userId)) };
  });
  const domain = await getDomain(key, row.domain);
  if (!verifyIdentity(domain, row.domain)) throw new OpError("Verify the domain first.", 409);
  let box: AgentMailInbox;
  try {
    box = await getInbox(key, row.address);
  } catch (error) {
    if (
      error instanceof AgentMailError &&
      error.status === 404 &&
      row.state === "provisioning" &&
      row.providerKeyTag === tag &&
      row.providerDomainId === domain.domainId &&
      row.provisionStartedAt &&
      Date.now() - row.provisionStartedAt.getTime() >= 120000
    ) {
      return transact(c, id, true, async (tx, fresh) => {
        if (fresh.revision !== row.revision || (await connection(tx, c.userId)).tag !== tag) throw changed();
        await transition(tx, c, row, "absent", { state: "dns", approvedUntil: null, approvedBy: null });
        return { state: "dns", absent: true };
      });
    }
    throw pending();
  }
  validateInbox(box, row);
  const claim = await transact(c, id, true, async (tx, fresh) => {
    if (fresh.revision !== row.revision || (await connection(tx, c.userId)).tag !== tag) throw changed();
    return transition(tx, c, fresh, "confirm", {
      state: "provisioning",
      providerKeyTag: tag,
      providerDomainId: domain.domainId,
    });
  });
  return connect(c, claim, box, true);
}
