// The reply handler (Card 0020, gap rows 15-24). Runs once per new INBOUND
// MailMessage, after inbox sync stores it:
//   form notification -> lead (form-leads.ts)
//   bounce            -> invalid + suppressed + stopped (bounce.ts)
//   auto reply        -> labelled, out-of-office shows in "Needs you"
//   real reply        -> opt-out / escalation / booking rules, model intent,
//                        company-wide stop, REPLIED, mirrored to the contact,
//                        reply.received, and a drafted answer (always
//                        PENDING_APPROVAL) for the five answerable intents.
// Nothing here sends mail. Nothing here removes an opt-out.

import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import type { MailMessage } from "@/generated/prisma/client";
import { getOutreachSettings } from "@/lib/outreach/settings";
import { emailDomain, isSuppressed, normalizeEmail } from "@/lib/outreach/suppression";
import { emitEvent } from "@/lib/outreach/events";
import { applyBounce } from "@/lib/outreach/bounce";
import { stripQuotedText } from "@/lib/outreach/opt-out-rules";
import { classifyDeterministic, classifyIntentWithModel, DRAFT_INTENTS, readOffer, writeAnswer, noDashes } from "@/lib/outreach/classify";
import { detectFormTool, processFormMail } from "@/lib/outreach/form-leads";
import { sendHandoff } from "@/lib/outreach/handoff";
import { cancelQueuedOutbound, recordOptOut, SEQUENCE_KINDS, stopEnrollments } from "@/lib/outreach/suppression-operations";

/* ----------------------------- Company scope ----------------------------- */

// Personal mailbox providers: a shared domain here says nothing about a company.
export const FREE_MAIL_DOMAINS: ReadonlySet<string> = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "yahoo.co.uk", "ymail.com",
  "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "pm.me", "gmx.com", "gmx.de", "gmx.net",
  "web.de", "mail.com", "yandex.com", "yandex.ru", "zoho.com", "fastmail.com", "hey.com", "tutanota.com", "qq.com", "163.com",
  "126.com", "naver.com", "orange.fr", "free.fr", "laposte.net", "libero.it", "t-online.de", "walla.co.il", "bezeqint.net",
  "hotmail.co.uk", "hotmail.fr", "outlook.fr", "yahoo.fr", "yahoo.es", "terra.com.br", "uol.com.br", "bol.com.br",
]);

export function isFreeMailDomain(domain: string | null | undefined): boolean {
  return !!domain && FREE_MAIL_DOMAINS.has(domain.toLowerCase());
}

/**
 * Who counts as "the same company" for a reply: the contact's entity, and the
 * sender's email domain unless it is a free-mail domain or one of our own.
 */
export function companyStopScope(input: {
  contact: { id: string; entityId: string | null } | null;
  fromAddr: string;
  ownDomains: string[];
}): { entityId: string | null; domain: string | null } {
  const domain = emailDomain(normalizeEmail(input.fromAddr));
  const own = new Set(input.ownDomains.map((d) => d.toLowerCase()));
  const usableDomain = domain && !isFreeMailDomain(domain) && !own.has(domain) ? domain : null;
  return { entityId: input.contact?.entityId ?? null, domain: usableDomain };
}

/**
 * Stop the sequence for everyone at the replying company and cancel their
 * queued cold emails and follow-ups. The replier gets stopReason "reply", the
 * colleagues "reply_from_company". For a sender who is not a contact, the
 * domain only counts when Scalar has already emailed someone there.
 */
export async function stopCompanyOnReply(
  userId: string,
  input: { contact: { id: string; entityId: string | null } | null; fromAddr: string; ownDomains: string[] },
): Promise<{ contactIds: string[]; stopped: number; cancelled: number }> {
  const scope = companyStopScope(input);
  const or: object[] = [];
  if (input.contact) or.push({ id: input.contact.id });
  if (scope.entityId) or.push({ entityId: scope.entityId });
  if (scope.domain) or.push({ email: { endsWith: `@${scope.domain}`, mode: "insensitive" } });
  if (or.length === 0) return { contactIds: [], stopped: 0, cancelled: 0 };

  if(!input.contact){
    const emailed=await prisma.outboundEmail.count({where:{userId,status:"SENT",contact:{is:{userId,OR:or}}}});
    if(!emailed)return {contactIds:[],stopped:0,cancelled:0};
  }
  // Read a bounded page of stable ids at a time so the stop also covers
  // corporate accounts larger than a single SQL parameter list.
  const contactIds:string[]=[];
  let stopped=0,cancelled=0;
  const take=1000;
  for(;;){
    const after=contactIds.at(-1);
    const people=await prisma.contact.findMany({where:{userId,OR:or,...(after?{id:{gt:after}}:{})},select:{id:true},orderBy:{id:"asc"},take});
    const ids=people.map(p=>p.id);
    if(!ids.length)break;
    contactIds.push(...ids);
    const self=input.contact?.id;
    if(self&&ids.includes(self))stopped+=await stopEnrollments(userId,[self],"reply");
    stopped+=await stopEnrollments(userId,ids.filter(id=>id!==self),"reply_from_company");
    cancelled+=await cancelQueuedOutbound(userId,ids,{kinds:SEQUENCE_KINDS,reason:"Cancelled because someone at this company replied."});
    if(ids.length<take)break;
  }
  return {contactIds,stopped,cancelled};
}

/* ------------------------------ Thread text ------------------------------ */

export const THREAD_CHAR_CAP = 24_000;

/**
 * The whole conversation with a contact, oldest first, for the writer:
 * our sent emails and their replies, quoted text and our footer stripped,
 * trimmed from the oldest end to fit THREAD_CHAR_CAP.
 */
export async function buildThreadText(userId: string, contactId: string, footerLines: (string | null | undefined)[], excludeMessageId?: string): Promise<string> {
  const [sent, received] = await Promise.all([
    prisma.outboundEmail.findMany({
      where: { userId, contactId, status: { in: ["SENT", "MAYBE_SENT"] } },
      orderBy: { sentAt: "desc" },
      take: 30,
      select: { subject: true, body: true, sentAt: true, createdAt: true },
    }),
    prisma.mailMessage.findMany({
      where: { userId, contactId, ...(excludeMessageId ? { id: { not: excludeMessageId } } : {}) },
      orderBy: { receivedAt: "desc" },
      take: 30,
      select: { direction: true, body: true, subject: true, receivedAt: true },
    }),
  ]);
  const items = [
    ...sent.map((s) => ({ at: s.sentAt ?? s.createdAt, who: "us", text: stripQuotedText(s.body, footerLines) })),
    ...received
      .filter((r) => r.direction === "INBOUND")
      .map((r) => ({ at: r.receivedAt, who: "them", text: stripQuotedText(r.body ?? "", footerLines) })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
  const blocks = items.filter((i) => i.text).map((i) => `[${i.who}, ${i.at.toISOString().slice(0, 10)}]\n${i.text}`);
  let out = blocks.join("\n\n");
  while (out.length > THREAD_CHAR_CAP && blocks.length > 1) {
    blocks.shift();
    out = blocks.join("\n\n");
  }
  return out.slice(-THREAD_CHAR_CAP);
}

/* -------------------------------- Drafting ------------------------------- */

function replySubject(subject: string | null): string {
  const s = (subject ?? "").trim();
  if (!s) return "Re: our conversation";
  return /^re:/i.test(s) ? s.slice(0, 300) : `Re: ${s}`.slice(0, 300);
}

/**
 * Draft a REPLY into the Outbox for one inbound message. Always
 * PENDING_APPROVAL. A provided body (from an agent) is used as-is after the
 * dash rule; otherwise the writer drafts it. Idempotent per inbound message.
 */
export async function draftReplyForMessage(
  userId: string,
  messageId: string,
  opts: { body?: string | null; subject?: string | null; instructions?: string | null; createdBy?: string; intent?: string | null } = {},
): Promise<{ id: string; alreadyExisted: boolean } | null> {
  const msg = await prisma.mailMessage.findFirst({ where: { id: messageId, userId } });
  if (!msg || msg.direction !== "INBOUND" || !msg.contactId) throw new OpError("Conversation message not found", 404);
  const contact = await prisma.contact.findFirst({ where: { id: msg.contactId, userId } });
  if (!contact) throw new OpError("Contact not found", 404);
  const to = normalizeEmail(msg.fromAddr);
  if (msg.senderDomainVerified === false) throw new OpError("The sender domain could not be verified. Review the conversation.", 409);
  if ((await isSuppressed(userId, to)).suppressed) throw new OpError("This person is on the never-email list", 409);

  const existing = await prisma.outboundEmail.findFirst({
    where: { userId, contactId: contact.id, kind: "REPLY", inReplyTo: msg.providerMessageId, status: { in: ["PENDING_APPROVAL", "APPROVED", "HELD"] } },
    select: { id: true, updatedAt:true },
  });
  if (existing && !opts.body) return { id: existing.id, alreadyExisted: true };

  let body = opts.body ? noDashes(opts.body.trim()) : null;
  let why = opts.body ? "Drafted by your agent." : "";
  if (!body) {
    const [settings, user] = await Promise.all([
      getOutreachSettings(userId),
      prisma.user.findUnique({ where: { id: userId }, select: { productContext: true } }),
    ]);
    const footers = [settings.optOutLine, settings.postalAddress];
    const written = await writeAnswer(userId, {
      kind: "reply",
      intent: opts.intent ?? msg.intent,
      contact: { name: contact.name, company: contact.company, title: contact.title },
      latest: stripQuotedText(msg.body ?? "", footers),
      thread: await buildThreadText(userId, contact.id, footers, msg.id),
      offer: readOffer(settings.offer),
      timeZone: settings.defaultTimezone,
      emailRules: settings.emailRules,
      productContext: user?.productContext ?? null,
      instructions: opts.instructions ?? null,
    });
    if (!written) return null;
    body = written.body;
    why = written.reasoning;
  }
  if (existing) {
    // Editing a draft invalidates its previous approval. Refuse a stale
    // edit if a worker has already claimed it or another reviewer changed it.
    const patched=await prisma.outboundEmail.updateMany({
      where:{ id:existing.id,userId,updatedAt:existing.updatedAt,claimedAt:null,
        status:{in:["PENDING_APPROVAL","APPROVED","HELD"]} },
      data:{ body, ...(opts.subject ? { subject: opts.subject.slice(0, 300) } : {}),
        status:"PENDING_APPROVAL",approvedAt:null,approvedBy:null,approvalStamp:null,
        reviewRevision:{increment:1},holdReasons:[],error:null },
    });
    if(patched.count!==1)throw new OpError("Reply changed. Review the current thread.",409);
    return { id: existing.id, alreadyExisted: true };
  }
  const draft = await prisma.outboundEmail.create({
    data: {
      userId,
      contactId: contact.id,
      mailboxId: msg.mailboxId,
      kind: "REPLY",
      status: "PENDING_APPROVAL",
      toAddr: to,
      subject: opts.subject?.slice(0, 300) || replySubject(msg.subject),
      body,
      whyPicked: `They replied${msg.intent ? ` (${msg.intent.replace(/_/g, " ")})` : ""}. ${why}`.trim(),
      threadId: msg.threadId,
      inReplyTo: msg.providerMessageId,
      createdBy: opts.createdBy ?? "scalar",
    },
    select: { id: true },
  });
  return { id: draft.id, alreadyExisted: false };
}

/* ------------------------------- The handler ----------------------------- */

const ANSWERED_STATUSES = new Set(["WON", "LOST"]);
// Intents that do not need a human to look (the list and the stop did the work).
const QUIET_INTENTS = new Set(["unsubscribe", "not_interested"]);

export interface HandleResult {
  intent: string | null;
  needsHuman: boolean;
  draftId?: string | null;
  skipped?: string;
}

async function finish(id: string, data: Partial<Pick<MailMessage, "intent" | "intentReason" | "optOutRule" | "optOutMatch" | "needsHuman">>): Promise<void> {
  await prisma.mailMessage.update({ where: { id }, data: { ...data, handledAt: new Date() } });
}

/**
 * Classify and act on one stored INBOUND message. Claims the row first
 * (handledAt) so two workers never handle it twice.
 */
export async function handleInboundMessage(userId: string, messageId: string): Promise<HandleResult> {
  const claim = await prisma.mailMessage.updateMany({
    where: {
      id: messageId,
      userId,
      direction: "INBOUND",
      intent: null,
      OR: [{ handledAt: null }, { handledAt: { lt: new Date(Date.now() - 15 * 60_000) } }],
    },
    data: { handledAt: new Date() },
  });
  if (claim.count === 0) return { intent: null, needsHuman: false, skipped: "already handled" };
  const msg = await prisma.mailMessage.findUniqueOrThrow({ where: { id: messageId } });

  const [settings, mailboxes] = await Promise.all([
    getOutreachSettings(userId),
    prisma.mailbox.findMany({ where: { userId }, select: { email: true } }),
  ]);
  const ownAddresses = mailboxes.map((m) => normalizeEmail(m.email));
  const ownDomains = [...new Set(ownAddresses.map((a) => emailDomain(a)).filter((d): d is string => !!d))];
  const from = normalizeEmail(msg.fromAddr);
  const headers = (msg.headers && typeof msg.headers === "object" ? msg.headers : {}) as Record<string, string>;

  // Keep opt-outs effective. Unverified AgentMail cannot trigger form imports,
  // automatic drafting, or company-wide changes.
  if (msg.senderDomainVerified === false) {
    const result = classifyDeterministic({
      from, subject:msg.subject, text:msg.body, headers, ownAddresses,
      footerLines:[settings.optOutLine,settings.postalAddress],
    });
    const opt = "optOut" in result ? result.optOut : null;
    if (opt && from.includes("@")) await recordOptOut(userId, {
      email:from, contactId:msg.contactId ?? undefined, rule:opt.rule,matched:opt.matched,sourceMessageId:msg.id,
    });
    const intent = opt ? "unsubscribe" : "other";
    await finish(msg.id, {
      intent, intentReason:"AgentMail could not confirm the sender domain. Review the original message.",
      optOutRule:opt?.rule ?? null,optOutMatch:opt?.matched ?? null, needsHuman:true,
    });
    return {intent,needsHuman:true};
  }

  // Our own mail (another of our inboxes, or a copy to ourselves) is not a reply.
  if (ownAddresses.includes(from)) {
    await finish(msg.id, { intent: "other", intentReason: "Sent from one of your own inboxes", needsHuman: false });
    return { intent: "other", needsHuman: false };
  }

  // A catch-up pass may include a historical form, booking, or unfinished
  // message from an earlier installation. Still enforce stops and opt-outs,
  // but never spend, draft or act on a stale or future-dated request.
  const now = Date.now();
  const expired = [msg.receivedAt, msg.createdAt].some(
    (stamp) => stamp && (now - stamp.getTime() > 2 * 86_400_000 || stamp.getTime() > now + 300_000),
  );

  // 0. Fresh form notifications become leads.
  const formTool = detectFormTool(from, settings.formSenders);
  if (formTool) {
    if (expired) {
      await finish(msg.id, {
        intent: "form_lead", needsHuman: true,
        intentReason: "Check the submission date before importing this form. No lead or answer was created.",
      });
      return { intent: "form_lead", needsHuman: true };
    }
    const res = await processFormMail(userId, msg, formTool);
    await finish(msg.id, { intent: "form_lead", intentReason: `${formTool} submission`, needsHuman: true });
    return { intent: "form_lead", needsHuman: true, draftId: res.draftId };
  }

  const footers = [settings.optOutLine, settings.postalAddress];
  const det = classifyDeterministic({ from, subject: msg.subject, text: msg.body, headers, ownAddresses, footerLines: footers });

  // 1. Bounces.
  if (det.stage === "bounce") {
    const { contactsMarked } = await applyBounce(userId, det.bounce, msg.id);
    const needsHuman = det.bounce.hard && !det.bounce.recipient;
    await finish(msg.id, {
      intent: "bounce",
      intentReason: `${det.bounce.reason}${det.bounce.recipient ? ` for ${det.bounce.recipient}` : ", recipient not readable"}${contactsMarked ? `, ${contactsMarked} contact(s) marked invalid` : ""}`,
      needsHuman,
    });
    return { intent: "bounce", needsHuman };
  }

  // 2. Automatic replies: labelled only. Never a company-wide stop.
  if (det.stage === "auto") {
    const needsHuman = det.auto.kind === "ooo" && !!msg.contactId;
    await finish(msg.id, { intent: det.auto.kind, intentReason: det.auto.reason, needsHuman });
    return { intent: det.auto.kind, needsHuman };
  }

  const contact = msg.contactId ? await prisma.contact.findFirst({ where: { id: msg.contactId, userId } }) : null;

  // 3. Opt-out by rule (seven languages, negation aware).
  let optOut = det.optOut;
  if (optOut) await recordOptOut(userId, { email: from, contactId: contact?.id, rule: optOut.rule, matched: optOut.matched, sourceMessageId: msg.id });

  if (expired) {
    const stop = await stopCompanyOnReply(userId, {
      contact: contact ? { id: contact.id, entityId: contact.entityId } : null, fromAddr: from, ownDomains,
    });
    const intent = det.escalation ? "escalate" : optOut ? "unsubscribe" : "other";
    const needsHuman = !!det.escalation || (!optOut && (!!contact || stop.contactIds.length > 0));
    await finish(msg.id, {
      intent, needsHuman, optOutRule: optOut?.rule ?? null, optOutMatch: optOut?.matched ?? null,
      intentReason: optOut ? "Opt-out recorded during inbox recovery." : "Check the message date before acting on this reply.",
    });
    return { intent, needsHuman };
  }

  // 4-6. Escalation, booking, then the model.
  let intent: string;
  let reason: string;
  if (det.escalation) {
    intent = "escalate";
    reason = `Escalated on "${det.escalation.matched}" (${det.escalation.rule})`;
  } else if (optOut) {
    intent = "unsubscribe";
    reason = `Opted out: "${optOut.matched}" (${optOut.rule})`;
  } else if (det.booking) {
    intent = "accepted_offer";
    reason = `Says they booked: "${det.booking.matched}"`;
  } else if (contact) {
    const m = await classifyIntentWithModel(userId, { latestClean: det.clean, subject: msg.subject });
    intent = m.intent;
    reason = m.reason;
    if (m.intent === "unsubscribe") {
      optOut = { rule: "model", matched: m.reason.slice(0, 200) };
      await recordOptOut(userId, { email: from, contactId: contact.id, rule: "model", matched: optOut.matched, sourceMessageId: msg.id });
    }
  } else {
    intent = "other";
    reason = "From someone who is not in your CRM";
  }

  // A real reply: stop everyone at the company.
  const stop = await stopCompanyOnReply(userId, { contact: contact ? { id: contact.id, entityId: contact.entityId } : null, fromAddr: from, ownDomains });
  if (!contact && stop.contactIds.length === 0) {
    // Ordinary mail from a stranger: keep it, label it, leave it alone.
    const label = det.escalation ? "escalate" : optOut ? "unsubscribe" : "other";
    await finish(msg.id, { intent: label, intentReason: reason, optOutRule: optOut?.rule ?? null, optOutMatch: optOut?.matched ?? null, needsHuman: !!det.escalation });
    return { intent: label, needsHuman: !!det.escalation };
  }

  if (contact) {
    // An opt-out leaves the pipeline status as it was (the stop and the list do the work).
    if (!optOut && !ANSWERED_STATUSES.has(contact.status) && contact.status !== "REPLIED") {
      await prisma.contact.update({ where: { id: contact.id }, data: { status: "REPLIED" } });
    }
    await prisma.contactEmail.create({
      data: { contactId: contact.id, direction: "INBOUND", fromAddr: from, toAddr: msg.toAddr, subject: msg.subject, body: msg.body, sentAt: msg.receivedAt },
    });
    await prisma.activity.create({
      data: {
        userId,
        contactId: contact.id,
        entityId: contact.entityId,
        kind: "reply",
        channel: "email",
        body: `Replied${msg.subject ? `: ${msg.subject.slice(0, 200)}` : ""} (${intent.replace(/_/g, " ")})`,
      },
    });
  }
  await emitEvent(userId, "reply.received", {
    messageId: msg.id,
    contactId: contact?.id ?? null,
    from,
    subject: msg.subject,
    intent,
    receivedAt: msg.receivedAt.toISOString(),
    stoppedContacts: stop.contactIds.length,
  });

  // Booking: record the meeting, stop this person's follow-ups.
  if (det.booking && contact && !det.escalation && !optOut) {
    const flagged = !det.booking.startsAt;
    const startsAt = det.booking.startsAt ?? new Date(Date.now() + 86_400_000);
    const meeting = await prisma.meeting.create({
      data: {
        userId,
        contactId: contact.id,
        title: `Meeting with ${contact.name ?? from}`,
        startsAt,
        source: "reply_detected",
        notes: `Detected in a reply: "${det.booking.matched}".${flagged ? " The reply named no time, so this is a placeholder a day out: please confirm the real time." : ""}`,
      },
    });
    await stopEnrollments(userId, [contact.id], "meeting_booked");
    await cancelQueuedOutbound(userId, [contact.id], { kinds: SEQUENCE_KINDS, reason: "Cancelled: a meeting was booked" });
    await emitEvent(userId, "meeting.booked", { meetingId: meeting.id, contactId: contact.id, startsAt: startsAt.toISOString(), timeConfirmed: !flagged, source: "reply_detected" });
  }

  // Draft an answer for the answerable intents (never for escalations or opt-outs).
  let draftId: string | null = null;
  if (contact && DRAFT_INTENTS.has(intent) && !optOut && !det.escalation) {
    // Store the intent first so the draft's "why" can name it.
    await prisma.mailMessage.update({ where: { id: msg.id }, data: { intent, intentReason: reason } });
    try {
      draftId = (await draftReplyForMessage(userId, msg.id, { intent }))?.id ?? null;
    } catch (e) {
      if (!(e instanceof OpError)) throw e;
    }
  }

  // Handoff on an accepted offer, best effort.
  if (intent === "accepted_offer" && contact && settings.handoffUrl) {
    await sendHandoff(settings.handoffUrl, {
      event: "offer.accepted",
      createdAt: new Date().toISOString(),
      contact: { id: contact.id, name: contact.name, email: contact.email, company: contact.company, title: contact.title },
      message: { id: msg.id, subject: msg.subject, excerpt: det.clean.slice(0, 1000), receivedAt: msg.receivedAt.toISOString() },
      intentReason: reason,
    });
  }

  const needsHuman = !QUIET_INTENTS.has(intent) || !!det.escalation;
  await finish(msg.id, { intent, intentReason: reason.slice(0, 500), optOutRule: optOut?.rule ?? null, optOutMatch: optOut?.matched ?? null, needsHuman });
  return { intent, needsHuman, draftId };
}
