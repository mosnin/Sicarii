// Form leads from email (Card 0020, gap row 47). Notification mail from the
// common form tools (or senders the tenant lists in OutreachSettings.formSenders)
// is parsed without a model: "Label: value" lines, tab or pipe tables, and
// question/answer line pairs. Each submission becomes an InboundLead and a
// Contact (source "form", deduplicated by email within the tenant), raises
// lead.created, and gets a first-answer draft that always waits for a human.
// At most 50 such drafts per tenant per day.

import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { createContact } from "@/lib/crm-operations";
import { emitEvent } from "@/lib/outreach/events";
import { getOutreachSettings } from "@/lib/outreach/settings";
import { isSuppressed, normalizeEmail, emailDomain } from "@/lib/outreach/suppression";
import { header } from "@/lib/outreach/auto-reply";
import { readOffer, writeAnswer } from "@/lib/outreach/classify";

export const LEAD_DRAFTS_PER_DAY = 50;

// Sender patterns per tool: address or domain suffix of the From address.
const FORM_TOOLS: { tool: string; match: RegExp }[] = [
  { tool: "Typeform", match: /@(?:[a-z0-9-]+\.)*typeform\.(?:com|io)$/ },
  { tool: "Tally", match: /@(?:[a-z0-9-]+\.)*tally\.so$/ },
  { tool: "Jotform", match: /@(?:[a-z0-9-]+\.)*jotform\.com$/ },
  { tool: "Formspree", match: /@(?:[a-z0-9-]+\.)*formspree\.io$/ },
  { tool: "Netlify Forms", match: /@(?:[a-z0-9-]+\.)*netlify\.(?:com|app)$/ },
  { tool: "Webflow", match: /@(?:[a-z0-9-]+\.)*webflow\.(?:com|io)$/ },
  { tool: "Squarespace", match: /@(?:[a-z0-9-]+\.)*squarespace\.(?:com|info)$/ },
  { tool: "Cognito Forms", match: /@(?:[a-z0-9-]+\.)*cognitoforms\.com$/ },
  { tool: "Paperform", match: /@(?:[a-z0-9-]+\.)*paperform\.co$/ },
  { tool: "Fillout", match: /@(?:[a-z0-9-]+\.)*fillout\.com$/ },
  { tool: "Formstack", match: /@(?:[a-z0-9-]+\.)*formstack\.com$/ },
  { tool: "Wufoo", match: /@(?:[a-z0-9-]+\.)*wufoo\.com$/ },
  { tool: "Google Forms", match: /^forms-receipts-noreply@google\.com$|^forms-noreply@google\.com$/ },
];

/** Which form tool sent this, or null. `extraSenders` are addresses or "@domain" entries. */
export function detectFormTool(from: string, extraSenders: string[] = []): string | null {
  const addr = normalizeEmail(from);
  for (const t of FORM_TOOLS) if (t.match.test(addr)) return t.tool;
  const domain = emailDomain(addr);
  for (const raw of extraSenders) {
    const s = raw.trim().toLowerCase();
    if (!s) continue;
    if (s === addr) return "Form";
    const d = s.replace(/^@/, "");
    if (!s.includes("@") || s.startsWith("@")) {
      if (domain && (domain === d || domain.endsWith(`.${d}`))) return "Form";
    }
  }
  return null;
}

export interface ParsedLead {
  name: string | null;
  email: string | null;
  phone: string | null;
  company: string | null;
  message: string | null;
  fields: Record<string, string>;
}

const EMAIL_RE = /[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const NOISE_LABEL = /^(?:from|to|subject|date|sent|reply to|cc|bcc|https?|www|view|manage|unsubscribe|powered by|submitted|submission id|ip address|user agent|page|form|referrer|time)$/i;

function cleanLabel(s: string): string {
  return s.replace(/^[\s*#_|>-]+|[\s*_|:]+$/g, "").replace(/\s+/g, " ").trim();
}
function cleanValue(s: string): string {
  return s.replace(/^[\s*_|]+|[\s*_|]+$/g, "").replace(/\s+/g, " ").trim().slice(0, 2000);
}

/** Read label/value pairs out of a notification body. */
export function parseFormFields(text: string): Record<string, string> {
  const fields: Record<string, string> = {};
  const add = (label: string, value: string) => {
    const l = cleanLabel(label);
    const v = cleanValue(value);
    if (!l || !v || l.length > 80 || NOISE_LABEL.test(l)) return;
    if (!(l in fields)) fields[l] = v;
  };
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    // Pipe table row: | Label | Value |
    const pipe = line.match(/^\|?\s*([^|]{1,80}?)\s*\|\s*([^|]+?)\s*\|?$/);
    if (pipe && !/^[-:\s|]+$/.test(line)) {
      add(pipe[1], pipe[2]);
      continue;
    }
    // Tab separated
    if (line.includes("\t")) {
      const [l, ...rest] = line.split("\t");
      add(l, rest.join(" "));
      continue;
    }
    // Label: value (the label must not look like a sentence or a URL)
    const colon = line.match(/^([^:]{1,80}):\s*(.*)$/);
    if (colon && !/https?$/i.test(colon[1]) && colon[1].split(/\s+/).length <= 8) {
      if (colon[2]) add(colon[1], colon[2]);
      else if (lines[i + 1]?.trim()) {
        add(colon[1], lines[i + 1]);
        i++;
      }
      continue;
    }
    // Question on one line, answer on the next (Typeform/Google Forms style).
    if (/\?$/.test(line) && lines[i + 1]?.trim() && !/\?$/.test(lines[i + 1].trim())) {
      add(line.replace(/\?$/, ""), lines[i + 1]);
      i++;
    }
  }
  return fields;
}

const FIELD_KEYS: Record<keyof Omit<ParsedLead, "fields">, RegExp> = {
  email: /\b(?:e-?mail|email address|correo|courriel|אימייל|מייל)\b/i,
  name: /\b(?:full name|your name|name|nombre|nom|שם)\b/i,
  phone: /\b(?:phone|mobile|cell|tel(?:ephone)?|whatsapp|tel[ée]fono|t[ée]l[ée]phone|טלפון)\b/i,
  company: /\b(?:company|organi[sz]ation|business|employer|empresa|soci[ée]t[ée]|entreprise|חברה)\b/i,
  message: /\b(?:message|comments?|how can we help|details|inquiry|enquiry|notes?|question|tell us|project|mensaje|הודעה)\b/i,
};

/** Turn a notification email into lead fields. No model, no guessing between candidates. */
export function parseFormLead(text: string, replyTo?: string | null): ParsedLead {
  const fields = parseFormFields(text);
  const out: ParsedLead = { name: null, email: null, phone: null, company: null, message: null, fields };
  let first: string | null = null;
  let last: string | null = null;
  for (const [label, value] of Object.entries(fields)) {
    const l = label.toLowerCase();
    if (/first name|given name/.test(l)) first ??= value;
    else if (/last name|surname|family name/.test(l)) last ??= value;
    else if (!out.email && FIELD_KEYS.email.test(l)) out.email = value.match(EMAIL_RE)?.[0]?.toLowerCase() ?? null;
    else if (!out.phone && FIELD_KEYS.phone.test(l)) out.phone = value;
    else if (!out.company && FIELD_KEYS.company.test(l)) out.company = value;
    else if (!out.name && FIELD_KEYS.name.test(l) && !EMAIL_RE.test(value)) out.name = value;
    else if (!out.message && FIELD_KEYS.message.test(l)) out.message = value;
  }
  if (!out.name && (first || last)) out.name = [first, last].filter(Boolean).join(" ");
  if (!out.email && replyTo) {
    const r = replyTo.match(EMAIL_RE)?.[0]?.toLowerCase() ?? null;
    if (r && !detectFormTool(r)) out.email = r;
  }
  if (out.name) out.name = out.name.slice(0, 200);
  if (out.company) out.company = out.company.slice(0, 200);
  if (out.phone) out.phone = out.phone.slice(0, 50);
  return out;
}

/* ------------------------------ Persistence ------------------------------ */

async function findOrCreateContact(userId: string, lead: ParsedLead): Promise<string | null> {
  if (!lead.email) return null;
  const existing = await prisma.contact.findFirst({
    where: { userId, email: { equals: lead.email, mode: "insensitive" } },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  if (existing) return existing.id;
  const created = await createContact(userId, {
    name: lead.name ?? undefined,
    email: lead.email,
    phone: lead.phone ?? undefined,
    company: lead.company ?? undefined,
    source: "form",
    tags: ["form-lead"],
  });
  return created.id;
}

async function draftsToday(userId: string): Promise<number> {
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  return prisma.outboundEmail.count({ where: { userId, kind: "LEAD_ANSWER", createdAt: { gte: start } } });
}

/** Draft the first answer for a lead, under the daily cap. Returns the draft id or null. */
export async function draftLeadAnswer(
  userId: string,
  input: { leadId: string; contactId: string; email: string; subject?: string | null; mailboxId?: string | null; createdBy?: string },
): Promise<string | null> {
  if ((await isSuppressed(userId, input.email)).suppressed) return null;
  if ((await draftsToday(userId)) >= LEAD_DRAFTS_PER_DAY) return null;
  const [lead, contact, settings, user] = await Promise.all([
    prisma.inboundLead.findFirst({ where: { id: input.leadId, userId } }),
    prisma.contact.findFirst({ where: { id: input.contactId, userId }, select: { name: true, company: true, title: true } }),
    getOutreachSettings(userId),
    prisma.user.findUnique({ where: { id: userId }, select: { productContext: true } }),
  ]);
  if (!lead || !contact) return null;
  const written = await writeAnswer(userId, {
    kind: "lead",
    contact,
    latest: [lead.message, ...Object.entries((lead.fields as Record<string, string> | null) ?? {}).map(([k, v]) => `${k}: ${v}`)].filter(Boolean).join("\n"),
    offer: readOffer(settings.offer),
    timeZone: settings.defaultTimezone,
    emailRules: settings.emailRules,
    productContext: user?.productContext ?? null,
  });
  if (!written) return null;
  const mailboxId =
    input.mailboxId ??
    (await prisma.mailbox.findFirst({ where: { userId, status: "ACTIVE" }, orderBy: { createdAt: "asc" }, select: { id: true } }))?.id ??
    null;
  const draft = await prisma.outboundEmail.create({
    data: {
      userId,
      contactId: input.contactId,
      mailboxId,
      kind: "LEAD_ANSWER",
      status: "PENDING_APPROVAL",
      toAddr: input.email,
      subject: input.subject ? `Re: ${input.subject.replace(/^(?:re:\s*)+/i, "")}`.slice(0, 300) : "Thanks for reaching out",
      body: written.body,
      whyPicked: `Filled in a form${lead.formTool ? ` (${lead.formTool})` : ""}. ${written.reasoning}`,
      createdBy: input.createdBy ?? "scalar",
    },
    select: { id: true },
  });
  return draft.id;
}

/** Handle one form-notification email already stored as a MailMessage. */
export async function processFormMail(
  userId: string,
  msg: { id: string; mailboxId: string; fromAddr: string; subject: string | null; body: string | null; headers: unknown },
  formTool: string,
): Promise<{ leadId: string; contactId: string | null; draftId: string | null }> {
  const headers = (msg.headers && typeof msg.headers === "object" ? msg.headers : {}) as Record<string, string>;
  const parsed = parseFormLead(msg.body ?? "", header(headers, "reply-to"));
  const contactId = await findOrCreateContact(userId, parsed);
  const lead = await prisma.inboundLead.create({
    data: {
      userId,
      contactId,
      formTool,
      name: parsed.name,
      email: parsed.email,
      phone: parsed.phone,
      company: parsed.company,
      message: parsed.message,
      fields: parsed.fields,
      sourceMessageId: msg.id,
    },
  });
  await emitEvent(userId, "lead.created", { leadId: lead.id, contactId, formTool, email: parsed.email, name: parsed.name, company: parsed.company });
  let draftId: string | null = null;
  if (contactId && parsed.email) {
    draftId = await draftLeadAnswer(userId, { leadId: lead.id, contactId, email: parsed.email, subject: null, mailboxId: msg.mailboxId });
  }
  return { leadId: lead.id, contactId, draftId };
}

/* ------------------------------- Lead ops -------------------------------- */

const LEAD_STATUSES = ["new", "answered", "dismissed"] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

export function listLeads(userId: string, input: { status?: LeadStatus; limit?: number } = {}) {
  return prisma.inboundLead.findMany({
    where: { userId, ...(input.status ? { status: input.status } : {}) },
    orderBy: { createdAt: "desc" },
    take: Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), 200),
  });
}

/** Manual add (human or agent). Creates the contact and drafts a first answer when asked. */
export async function createLead(
  userId: string,
  input: { name?: string | null; email?: string | null; phone?: string | null; company?: string | null; message?: string | null; draft?: boolean; createdBy?: string },
) {
  const email = input.email ? normalizeEmail(input.email) : null;
  if (email && !EMAIL_RE.test(email)) throw new OpError("Not an email address", 400);
  if (!email && !input.phone && !input.name) throw new OpError("A lead needs at least a name, email or phone", 400);
  const parsed: ParsedLead = {
    name: input.name?.trim().slice(0, 200) || null,
    email,
    phone: input.phone?.trim().slice(0, 50) || null,
    company: input.company?.trim().slice(0, 200) || null,
    message: input.message?.trim().slice(0, 5000) || null,
    fields: {},
  };
  const contactId = await findOrCreateContact(userId, parsed);
  const lead = await prisma.inboundLead.create({
    data: { userId, contactId, formTool: "manual", name: parsed.name, email, phone: parsed.phone, company: parsed.company, message: parsed.message },
  });
  await emitEvent(userId, "lead.created", { leadId: lead.id, contactId, formTool: "manual", email, name: parsed.name, company: parsed.company });
  const draftId =
    input.draft && contactId && email ? await draftLeadAnswer(userId, { leadId: lead.id, contactId, email, createdBy: input.createdBy }) : null;
  return { lead, draftId };
}

export async function updateLeadStatus(userId: string, id: string, status: LeadStatus) {
  if (!LEAD_STATUSES.includes(status)) throw new OpError("status must be new, answered or dismissed", 400);
  const lead = await prisma.inboundLead.findUnique({ where: { id } });
  if (!lead || lead.userId !== userId) throw new OpError("Lead not found", 404);
  return prisma.inboundLead.update({ where: { id }, data: { status } });
}
