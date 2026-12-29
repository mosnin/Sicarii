// The Outbox: every email Scalar would send waits here for a human (or, with
// autopilot on, for the deterministic gate + autopilot review). Approving,
// sending, resuming and turning autopilot on are human-only: they are called
// from REST routes behind a signed-in session, never from MCP tools.

import { prisma } from "@/lib/prisma";
import { BUILT_IN_PLAYBOOKS } from "@/lib/outreach/playbooks";
import type { OutboundEmail, OutboundKind, OutboundStatus } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { clampListLimit } from "@/lib/crm-operations";
import { getOutreachSettings } from "@/lib/outreach/settings";
import { gateEmail, runGate } from "@/lib/outreach/gate";
import { autopilotReview, registerReviewCorpus, reviewCorpus } from "@/lib/outreach/autopilot-review";

// Autopilot holds any email quoting 12+ words of Scalar's own playbooks.
registerReviewCorpus(BUILT_IN_PLAYBOOKS.map((p) => p.body));
import { isSuppressed, normalizeEmail, suppress } from "@/lib/outreach/suppression";
import {reversible,cancellation} from "./suppression-operations";
import { emitEvent } from "@/lib/outreach/events";
import {approveByPolicy,changeAutopilot} from "./review-policy";
import {announceMail} from "@/lib/sales/live";


const CONTACT_VIEW = { select: { id: true, name: true, email: true, company: true, title: true, status: true, emailStatus: true } } as const;

export const AUTOPILOT = "autopilot";

export function listOutbox(userId: string, input: { status?: OutboundStatus | OutboundStatus[]; limit?: number } = {}) {
  const status = Array.isArray(input.status) ? { in: input.status } : input.status;
  return prisma.outboundEmail.findMany({
    where: { userId,contact:{is:{userId}},OR:[{mailboxId:null},{mailbox:{is:{userId}}}], ...(status ? { status } : {}) },
    omit:{approvalStamp:true,deliveryFrom:true,deliveryFooter:true},
    // The oldest waiting email first: it has waited longest for a decision.
    orderBy: input.status==="SENT"?[{sentAt:"desc"},{id:"desc"}]:[{createdAt:"asc"},{id:"asc"}],
    take: clampListLimit(input.limit),
    include: { contact: CONTACT_VIEW, mailbox: { select: { id: true, email: true } } },
  });
}

async function getOwned(userId: string, id: string) {
  const row = await prisma.outboundEmail.findFirst({ where: { id,userId,contact:{is:{userId}},OR:[{mailboxId:null},{mailbox:{is:{userId}}}] },omit:{approvalStamp:true,deliveryFrom:true,deliveryFooter:true}, include: { contact: CONTACT_VIEW, mailbox: { select: { id: true, email: true } } } });
  if (!row || row.userId !== userId) throw new OpError("Email not found", 404);
  return row;
}

export async function getOutboundEmail(userId: string, id: string) {
  const row = await getOwned(userId, id);
  // The human can reserve the message in Scalar. An agent read never
  // exports the body or recipient in a third-party URL.
  return { ...row, composeUrl:null, reviewPath:"/outbox?focus="+encodeURIComponent(row.id) };
}

/** "Open in Gmail": a compose window prefilled with this email, for sending by hand. */
export function gmailComposeUrl(row: Pick<OutboundEmail, "toAddr" | "subject" | "body">, fromEmail?: string | null): string {
  const q = new URLSearchParams({ view: "cm", fs: "1", to: row.toAddr, su: row.subject, body: row.body });
  if (fromEmail) q.set("authuser", fromEmail);
  return `https://mail.google.com/mail/?${q.toString()}`;
}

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
  await announceMail(userId);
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
      where: { userId, toAddr:{equals:email,mode:"insensitive"}, ...reversible },
      data: cancellation("Recipient unsubscribed"),
    }),
  ]);
  await emitEvent(userId, "opt_out.recorded", { email, rule, contactIds: ids });
  return { email, stoppedEnrollments: stopped.count, cancelledEmails: cancelled.count };
}

/* -------------------------------- autopilot -------------------------------- */

/** Human-only. On needs the literal confirm word; off pulls back every
 *  autopilot-approved email that has not started sending. */
export async function setAutopilot(userId:string,input:{on:boolean;confirm?:string;includeWaiting?:boolean},actorId:string){
  if(input.on&&input.confirm!==AUTOPILOT)throw new OpError('Type "autopilot" to confirm. Emails will go out without your click.',400);
  return changeAutopilot(userId,actorId,input.on,input.includeWaiting===true);
}

/** The drain's autopilot step: approve waiting cold-type emails that pass the
 *  gate and the autopilot review; hold the rest with reasons. Replies and
 *  lead answers always wait for a human. */
export async function autopilotApprovePending(userId: string, corpus: string[] = reviewCorpus(), limit = 100) {
  const settings = await getOutreachSettings(userId);
  if (!settings.autopilot||!settings.agentAccessEnabled||!settings.autopilotBy||!settings.autopilotSince||settings.sendingPaused) return { approved: 0, held: 0 };
  return approveByPolicy(userId,settings.autopilotBy,settings.autopilotSince,corpus,limit);
}
