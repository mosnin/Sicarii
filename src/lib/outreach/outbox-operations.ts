// The Outbox: every email Scalar would send waits here for a human (or, with
// autopilot on, for the deterministic gate + autopilot review). Approving,
// sending, resuming and turning autopilot on are human-only: they are called
// from REST routes behind a signed-in session, never from MCP tools.

import { prisma } from "@/lib/prisma";
import { BUILT_IN_PLAYBOOKS } from "@/lib/outreach/playbooks";
import type { OutboundEmail, OutboundKind, OutboundStatus } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { clampListLimit } from "@/lib/crm-operations";
import { getOutreachSettings, updateOutreachSettings } from "@/lib/outreach/settings";
import { gateEmail, runGate, type GateIssue } from "@/lib/outreach/gate";
import { autopilotReview, registerReviewCorpus, reviewCorpus } from "@/lib/outreach/autopilot-review";

// Autopilot holds any email quoting 12+ words of Scalar's own playbooks.
registerReviewCorpus(BUILT_IN_PLAYBOOKS.map((p) => p.body));
import { isSuppressed, normalizeEmail, suppress } from "@/lib/outreach/suppression";
import { emitEvent } from "@/lib/outreach/events";
import { recordSent } from "@/lib/outreach/sender";

const CONTACT_VIEW = { select: { id: true, name: true, email: true, company: true, title: true, status: true, emailStatus: true } } as const;

const EDITABLE: OutboundStatus[] = ["PENDING_APPROVAL", "HELD"];
const AUTOPILOT_KINDS: OutboundKind[] = ["COLD", "FOLLOW_UP", "BREAKUP"];
export const AUTOPILOT = "autopilot";

export function listOutbox(userId: string, input: { status?: OutboundStatus | OutboundStatus[]; limit?: number } = {}) {
  const status = Array.isArray(input.status) ? { in: input.status } : input.status;
  return prisma.outboundEmail.findMany({
    where: { userId, ...(status ? { status } : {}) },
    // The oldest waiting email first: it has waited longest for a decision.
    orderBy: { createdAt: input.status === "SENT" ? "desc" : "asc" },
    take: clampListLimit(input.limit),
    include: { contact: CONTACT_VIEW, mailbox: { select: { id: true, email: true } } },
  });
}

async function getOwned(userId: string, id: string) {
  const row = await prisma.outboundEmail.findUnique({ where: { id }, include: { contact: CONTACT_VIEW, mailbox: { select: { id: true, email: true } } } });
  if (!row || row.userId !== userId) throw new OpError("Email not found", 404);
  return row;
}

export async function getOutboundEmail(userId: string, id: string) {
  const row = await getOwned(userId, id);
  return { ...row, composeUrl: gmailComposeUrl(row, row.mailbox?.email ?? null) };
}

/** "Open in Gmail": a compose window prefilled with this email, for sending by hand. */
export function gmailComposeUrl(row: Pick<OutboundEmail, "toAddr" | "subject" | "body">, fromEmail?: string | null): string {
  const q = new URLSearchParams({ view: "cm", fs: "1", to: row.toAddr, su: row.subject, body: row.body });
  if (fromEmail) q.set("authuser", fromEmail);
  return `https://mail.google.com/mail/?${q.toString()}`;
}

export async function editOutboundEmail(userId: string, id: string, input: { subject?: string; body?: string; toAddr?: string }) {
  const row = await getOwned(userId, id);
  if (!EDITABLE.includes(row.status)) throw new OpError("Only waiting or held emails can be edited", 409);
  const subject = input.subject?.trim();
  const body = input.body?.trim();
  const toAddr = input.toAddr?.trim();
  if (subject === "" || body === "" || toAddr === "") throw new OpError("Subject, body and recipient cannot be empty", 400);
  const res = await prisma.outboundEmail.updateMany({
    where: { id, userId, status: { in: EDITABLE } },
    data: {
      ...(subject !== undefined ? { subject } : {}),
      ...(body !== undefined ? { body } : {}),
      ...(toAddr !== undefined ? { toAddr: normalizeEmail(toAddr) } : {}),
      // An edit answers the hold: it waits for a fresh decision.
      status: "PENDING_APPROVAL",
      holdReasons: [],
    },
  });
  if (res.count !== 1) throw new OpError("This email changed while you were editing it", 409);
  return getOwned(userId, id);
}

async function gateRow(userId: string, row: OutboundEmail & { contact: { email: string | null; emailStatus: string | null } }, sendToRisky: boolean) {
  return runGate(userId, row, row.contact, { sendToRisky });
}

/** Human approval. Runs the gate: a pass is APPROVED (stamped with who), a
 *  fail is HELD with the reasons. `actorId` is the human's users.id. */
export async function approveOutboundEmail(userId: string, actorId: string, id: string): Promise<{ email: OutboundEmail; issues: GateIssue[] }> {
  const row = await getOwned(userId, id);
  if (!EDITABLE.includes(row.status)) throw new OpError("This email has already been decided", 409);
  const settings = await getOutreachSettings(userId);
  const issues = await gateRow(userId, row, settings.sendToRisky);
  const data = issues.length
    ? { status: "HELD" as const, holdReasons: issues as unknown as object }
    : { status: "APPROVED" as const, holdReasons: [], approvedBy: actorId, approvedAt: new Date() };
  const res = await prisma.outboundEmail.updateMany({ where: { id, userId, status: { in: EDITABLE } }, data });
  if (res.count !== 1) throw new OpError("This email has already been decided", 409);
  const email = await prisma.outboundEmail.findUniqueOrThrow({ where: { id } });
  return { email, issues };
}

/** Approve every waiting email that passes the gate; the rest stay waiting, with reasons reported. */
export async function approveAllOutbound(userId: string, actorId: string, input: { ids?: string[] } = {}) {
  const settings = await getOutreachSettings(userId);
  const rows = await prisma.outboundEmail.findMany({
    where: { userId, status: "PENDING_APPROVAL", ...(input.ids?.length ? { id: { in: input.ids } } : {}) },
    include: { contact: { select: { email: true, emailStatus: true } } },
    orderBy: { createdAt: "asc" },
    take: 200,
  });
  const approved: string[] = [];
  const skipped: { id: string; issues: GateIssue[] }[] = [];
  for (const row of rows) {
    const issues = await gateRow(userId, row, settings.sendToRisky);
    if (issues.length) {
      skipped.push({ id: row.id, issues });
      continue;
    }
    const res = await prisma.outboundEmail.updateMany({
      where: { id: row.id, userId, status: "PENDING_APPROVAL" },
      data: { status: "APPROVED", approvedBy: actorId, approvedAt: new Date(), holdReasons: [] },
    });
    if (res.count === 1) approved.push(row.id);
  }
  return { approved: approved.length, approvedIds: approved, skipped };
}

export async function rejectOutboundEmail(userId: string, id: string) {
  await getOwned(userId, id);
  const res = await prisma.outboundEmail.updateMany({ where: { id, userId, status: { in: EDITABLE } }, data: { status: "REJECTED" } });
  if (res.count !== 1) throw new OpError("Only waiting or held emails can be rejected", 409);
  return prisma.outboundEmail.findUniqueOrThrow({ where: { id } });
}

/** Stop an email that has not started sending (waiting, held or approved). */
export async function cancelOutboundEmail(userId: string, id: string) {
  await getOwned(userId, id);
  const res = await prisma.outboundEmail.updateMany({
    where: { id, userId, claimedAt: null, status: { in: ["PENDING_APPROVAL", "HELD", "APPROVED"] } },
    data: { status: "CANCELLED" },
  });
  if (res.count !== 1) throw new OpError("This email is already sending or decided", 409);
  return prisma.outboundEmail.findUniqueOrThrow({ where: { id } });
}

/** The human sent it outside Scalar (or confirmed a MAYBE_SENT went out):
 *  mark SENT and mirror it into the CRM like an engine send. */
export async function markOutboundSent(userId: string, actorId: string, id: string, input: { sentAt?: Date } = {}) {
  const row = await getOwned(userId, id);
  const sentAt = input.sentAt && input.sentAt.getTime() <= Date.now() ? input.sentAt : new Date();
  const from: OutboundStatus[] = ["PENDING_APPROVAL", "HELD", "APPROVED", "MAYBE_SENT", "FAILED"];
  const res = await prisma.outboundEmail.updateMany({
    where: { id, userId, status: { in: from }, OR: [{ claimedAt: null }, { status: { in: ["MAYBE_SENT", "FAILED"] } }] },
    data: { status: "SENT", sentAt, approvedBy: row.approvedBy ?? actorId, approvedAt: row.approvedAt ?? new Date(), error: null },
  });
  if (res.count !== 1) throw new OpError("This email is already sending or decided", 409);
  // A MAYBE_SENT row already counted toward caps; the CRM mirror is still owed.
  await recordSent(userId, { ...row, approvedBy: row.approvedBy ?? actorId }, row.contact.status, {
    sentAt,
    fromAddr: row.mailbox?.email ?? "",
    text: row.body,
  });
  return prisma.outboundEmail.findUniqueOrThrow({ where: { id } });
}

/* -------------------------------- drafting -------------------------------- */

export interface QueueEmailInput {
  contactId: string;
  subject: string;
  body: string;
  kind?: Extract<OutboundKind, "MANUAL" | "COLD">;
  campaignId?: string | null;
  whyPicked?: string | null;
  createdBy?: string | null;
}

/** Put a drafted email into the Outbox as PENDING_APPROVAL. Never sends.
 *  Returns the gate's preview so the drafter can fix problems early. */
export async function queueOutboundEmail(userId: string, input: QueueEmailInput) {
  const contact = await prisma.contact.findUnique({ where: { id: input.contactId }, select: { id: true, userId: true, email: true, emailStatus: true } });
  if (!contact || contact.userId !== userId) throw new OpError("Contact not found", 404);
  if (!contact.email) throw new OpError("This contact has no email address", 400);
  if (input.campaignId) {
    const c = await prisma.campaign.findUnique({ where: { id: input.campaignId }, select: { userId: true } });
    if (!c || c.userId !== userId) throw new OpError("Campaign not found", 404);
  }
  const subject = input.subject.trim();
  const body = input.body.trim();
  if (!subject || !body) throw new OpError("Subject and body are required", 400);
  const kind = input.kind ?? "MANUAL";
  const settings = await getOutreachSettings(userId);
  const preview = await runGate(userId, { kind, subject, body, toAddr: contact.email, contactId: contact.id }, contact, settings);
  const email = await prisma.outboundEmail.create({
    data: {
      userId,
      contactId: contact.id,
      campaignId: input.campaignId ?? null,
      kind,
      status: "PENDING_APPROVAL",
      toAddr: normalizeEmail(contact.email),
      subject,
      body,
      whyPicked: input.whyPicked ?? null,
      createdBy: input.createdBy ?? null,
    },
  });
  return { email, gate: preview };
}

/** Gate + autopilot review over draft text, without saving anything. */
export async function reviewDraft(
  userId: string,
  input: { contactId: string; subject: string; body: string; kind?: OutboundKind; senderEmail?: string | null },
) {
  const contact = await prisma.contact.findUnique({ where: { id: input.contactId }, select: { userId: true, email: true, emailStatus: true } });
  if (!contact || contact.userId !== userId) throw new OpError("Contact not found", 404);
  const settings = await getOutreachSettings(userId);
  const sup = contact.email ? await isSuppressed(userId, contact.email) : { suppressed: false as const, reason: undefined };
  const gate = gateEmail({
    kind: input.kind ?? "COLD",
    subject: input.subject,
    body: input.body,
    toAddr: contact.email ?? "",
    contact,
    sendToRisky: settings.sendToRisky,
    suppressed: sup.suppressed,
    suppressedReason: sup.reason ?? null,
  });
  const sender = input.senderEmail ?? (await prisma.mailbox.findFirst({ where: { userId, status: "ACTIVE" }, select: { email: true } }))?.email ?? "";
  const review = autopilotReview({
    subject: input.subject,
    body: input.body,
    senderEmail: sender,
    allowedLinkDomains: settings.allowedLinkDomains,
    allowedPhones: settings.allowedPhones,
    corpus: reviewCorpus(),
  });
  return { passesGate: gate.length === 0, gate, passesAutopilotReview: review.length === 0, autopilotReview: review };
}

/* -------------------------------- opt-out -------------------------------- */

/** The recipient clicked unsubscribe: never email them again, stop their
 *  sequences, and pull every email to them that has not started sending. */
export async function optOutAddress(userId: string, address: string, rule = "list_unsubscribe") {
  const email = normalizeEmail(address);
  await suppress(userId, { kind: "EMAIL", value: email, reason: "opt_out", rule, matched: "unsubscribe link" });
  const contacts = await prisma.contact.findMany({ where: { userId, email: { equals: email, mode: "insensitive" } }, select: { id: true } });
  const ids = contacts.map((c) => c.id);
  const [stopped, cancelled] = await Promise.all([
    ids.length
      ? prisma.campaignEnrollment.updateMany({ where: { userId, contactId: { in: ids }, status: "ACTIVE" }, data: { status: "STOPPED", stopReason: "opt_out", nextDueAt: null } })
      : Promise.resolve({ count: 0 }),
    prisma.outboundEmail.updateMany({
      where: { userId, toAddr: email, claimedAt: null, status: { in: ["PENDING_APPROVAL", "HELD", "APPROVED"] } },
      data: { status: "CANCELLED", error: "Recipient unsubscribed" },
    }),
  ]);
  await emitEvent(userId, "opt_out.recorded", { email, rule, contactIds: ids });
  return { email, stoppedEnrollments: stopped.count, cancelledEmails: cancelled.count };
}

/* -------------------------------- autopilot -------------------------------- */

/** Human-only. On needs the literal confirm word; off pulls back every
 *  autopilot-approved email that has not started sending. */
export async function setAutopilot(userId: string, input: { on: boolean; confirm?: string }) {
  if (input.on) {
    if (input.confirm !== AUTOPILOT) throw new OpError('Type "autopilot" to confirm. Emails will go out without your click.', 400);
    const settings = await updateOutreachSettings(userId, { autopilot: true, autopilotSince: new Date() });
    return { autopilot: settings.autopilot, autopilotSince: settings.autopilotSince, pulledBack: 0 };
  }
  await updateOutreachSettings(userId, { autopilot: false, autopilotSince: null });
  const res = await prisma.outboundEmail.updateMany({
    where: { userId, status: "APPROVED", approvedBy: AUTOPILOT, claimedAt: null, sentAt: null },
    data: { status: "PENDING_APPROVAL", approvedBy: null, approvedAt: null },
  });
  return { autopilot: false, autopilotSince: null, pulledBack: res.count };
}

/** The drain's autopilot step: approve waiting cold-type emails that pass the
 *  gate and the autopilot review; hold the rest with reasons. Replies and
 *  lead answers always wait for a human. */
export async function autopilotApprovePending(userId: string, corpus: string[] = reviewCorpus(), limit = 100) {
  const settings = await getOutreachSettings(userId);
  if (!settings.autopilot) return { approved: 0, held: 0 };
  const rows = await prisma.outboundEmail.findMany({
    where: { userId, status: "PENDING_APPROVAL", kind: { in: AUTOPILOT_KINDS } },
    include: { contact: { select: { email: true, emailStatus: true } } },
    orderBy: { createdAt: "asc" },
    take: limit,
  });
  if (!rows.length) return { approved: 0, held: 0 };
  const boxes = await prisma.mailbox.findMany({ where: { userId, status: "ACTIVE" }, select: { id: true, email: true } });
  let approved = 0;
  let held = 0;
  for (const row of rows) {
    const gate = await gateRow(userId, row, settings.sendToRisky);
    // Review against the inbox it will most likely leave from: its pinned inbox, else the first active one.
    const sender = boxes.find((b) => b.id === row.mailboxId)?.email ?? boxes[0]?.email ?? "";
    const review = autopilotReview({
      subject: row.subject,
      body: row.body,
      senderEmail: sender,
      allowedLinkDomains: settings.allowedLinkDomains,
      allowedPhones: settings.allowedPhones,
      corpus,
    });
    const issues = [...gate, ...review];
    const data = issues.length
      ? { status: "HELD" as const, holdReasons: issues as unknown as object }
      : { status: "APPROVED" as const, approvedBy: AUTOPILOT, approvedAt: new Date(), holdReasons: [] };
    const res = await prisma.outboundEmail.updateMany({ where: { id: row.id, userId, status: "PENDING_APPROVAL" }, data });
    if (res.count === 1) {
      if (issues.length) held++;
      else approved++;
    }
  }
  return { approved, held };
}
