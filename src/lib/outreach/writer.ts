import { historyBlock } from "@/lib/outreach-permissions";
import { emailDomain, normalizeEmail } from "./suppression";
import { preservesEvidence } from "./copy-evidence";
import { campaignAuthority, campaignWrite, type Caller } from "./campaign-access";
import { writerKnowledge } from "@/lib/knowledge-store";
import { groundingRule } from "@/lib/knowledge";
// The campaign writer (Card 0020, gap rows 3, 25-27, 29, 30). Writes one email
// per enrollment step from GROUNDED facts only, checks it against the style
// rules in code, gives one rewrite, and puts a passing draft in the Outbox as
// PENDING_APPROVAL. Nothing here sends: the approval and send paths own that.
//
// Grounding, in order of trust:
//   - CRM columns on the contact and entity (fields whose provenance says the
//     match was a guess are left out: the enrichment accuracy rule)
//   - site facts: entity description, analyze-site result, EntitySignal rows
//     (all from the web, so fenced with wrapUntrusted)
//   - the operator's productContext, offer, campaign brief and email rules
//
// "No tip, no email": with settings.requireTip a first email is written only
// when the model can name the one grounded finding it is built on. Three
// unusable drafts stop the enrollment ("write_failed"); retryWrites puts
// stopped enrollments back in line.

import { generateObject } from "ai";
import { openai } from "@ai-sdk/openai";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import type { OutboundKind, OutboundStatus, Prisma } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { withCredits } from "@/lib/credits";
import { getOutreachSettings, type OutreachSettings } from "@/lib/outreach/settings";
import { isSuppressed } from "@/lib/outreach/suppression";
import { wrapUntrusted, UNTRUSTED_INSTRUCTION } from "@/lib/outreach/untrusted";
import { buildSiteFacts, type SiteFact } from "@/lib/outreach/site-facts";
import { getOffer, offerPromptText, parseOffer, type Offer } from "@/lib/outreach/offer";
import {
  getCustomPlaybooks,
  playbooksPromptText,
  selectPlaybooks,
  type Playbook,
} from "@/lib/outreach/playbooks";
import {
  countWords,
  describeViolations,
  kindForStep,
  lintEmail,
  rewriteOnce,
  styleRulesText,
  type EmailKind,
  type StyleViolation,
} from "@/lib/outreach/email-style";

const MODEL = process.env.OPENAI_OUTREACH_MODEL ?? "gpt-5-mini";

/** Unusable drafts (each after its one rewrite) before an enrollment stops. */
export const MAX_WRITE_ATTEMPTS = 3;
export const MAX_EMAIL_RULES_CHARS = 20_000;
/** Provenance below this confidence is a guess: the field is not used. */
const MIN_FIELD_CONFIDENCE = 50;

/* ------------------------------ Grounding ----------------------------- */

export interface GroundedContact {
  id: string;
  name: string | null;
  email: string | null;
  emailStatus: string | null;
  title: string | null;
  company: string | null;
  location: string | null;
  notes: string | null;
  enrichment: unknown;
}

export interface GroundedEntity {
  id: string;
  name: string;
  domain: string | null;
  website: string | null;
  industry: string | null;
  size: string | null;
  location: string | null;
  description: string | null;
  enrichment: unknown;
  fitScore: number | null;
  fitReasons: unknown;
}

export interface Grounding {
  contact: GroundedContact;
  entity: GroundedEntity | null;
  /** Trusted CRM facts (columns), one per line. */
  crmFacts: string[];
  /** Web-sourced facts, fenced before they reach the model. */
  siteFacts: SiteFact[];
  /** Web-sourced contact enrichment / notes, fenced. */
  contactWebText: string | null;
  signalCodes: string[];
  productContext: string | null;
  offer: Offer | null;
  brief: string | null;
  emailRules: string | null;
  startup: boolean;
}

/** Contact fields whose stored provenance says the value was a low-confidence guess. */
export function untrustedFields(rows: { field: string; confidence: number }[]): Set<string> {
  return new Set(rows.filter((r) => r.confidence < MIN_FIELD_CONFIDENCE).map((r) => r.field));
}

function smallCompany(size: string | null | undefined): boolean {
  if (!size) return false;
  const nums = (size.match(/\d[\d,]*/g) ?? []).map((n) => Number(n.replace(/,/g, "")));
  if (nums.length === 0) return /startup|seed|small/i.test(size);
  return Math.max(...nums) <= 50;
}

function compactEnrichment(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of ["headline", "bio", "summary", "about", "seniority", "department"]) {
    const v = r[key];
    if (typeof v === "string" && v.trim()) parts.push(`${key}: ${v.trim().slice(0, 300)}`);
  }
  return parts.length ? parts.join("\n") : null;
}

/** Pure: the trusted CRM fact lines from a contact + entity. */
export function crmFactLines(
  contact: GroundedContact,
  entity: GroundedEntity | null,
  skip: Set<string>,
): string[] {
  const lines: string[] = [];
  const keep = (field: string, v: string | null | undefined) => !!v && v.trim() && !skip.has(field);
  if (keep("name", contact.name)) lines.push(`Name: ${contact.name}`);
  if (keep("title", contact.title)) lines.push(`Title: ${contact.title}`);
  const company = entity?.name ?? contact.company;
  if (keep("company", company)) lines.push(`Company: ${company}`);
  if (entity?.domain) lines.push(`Company domain: ${entity.domain}`);
  if (keep("location", contact.location)) lines.push(`Location: ${contact.location}`);
  return lines;
}

export async function loadGrounding(
  userId: string,
  contactId: string,
  opts: { settings?: OutreachSettings; brief?: string | null } = {},
): Promise<Grounding> {
  const contact = await prisma.contact.findFirst({
    where: { id: contactId, userId },
    select: {
      id: true,
      name: true,
      email: true,
      emailStatus: true,
      title: true,
      company: true,
      location: true,
      notes: true,
      enrichment: true,
      entity: {
        select: {
          id: true,
          name: true,
          domain: true,
          website: true,
          industry: true,
          size: true,
          location: true,
          description: true,
          enrichment: true,
          fitScore: true,
          fitReasons: true,
        },
      },
    },
  });
  if (!contact) throw new OpError("Contact not found", 404);
  const entity = contact.entity ?? null;
  const settings = opts.settings ?? (await getOutreachSettings(userId));

  const [provenance, signals, productContext] = await Promise.all([
    prisma.fieldProvenance.findMany({
      where: { recordType: "contact", recordId: contact.id, stale: false },
      select: { field: true, confidence: true },
    }),
    entity
      ? prisma.entitySignal.findMany({
          where: { userId, entityId: entity.id },
          orderBy: { observedAt: "desc" },
          take: 40,
          select: { code: true, num: true, text: true, evidence: true, source: true, observedAt: true },
        })
      : Promise.resolve([]),
    writerKnowledge(userId),
  ]);

  const skip = untrustedFields(provenance);
  const siteFacts = entity ? buildSiteFacts(entity, signals) : [];
  const contactWeb = [
    compactEnrichment(contact.enrichment),
    contact.notes?.trim() ? `notes: ${contact.notes.trim().slice(0, 800)}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  return {
    contact: { ...contact, enrichment: contact.enrichment },
    entity,
    crmFacts: crmFactLines(contact, entity, skip),
    siteFacts,
    contactWebText: contactWeb || null,
    signalCodes: [...new Set(signals.map((s) => s.code))],
    productContext,
    offer: parseOffer(settings.offer),
    brief: opts.brief?.trim() || null,
    emailRules: settings.emailRules?.trim()
      ? settings.emailRules.trim().slice(0, MAX_EMAIL_RULES_CHARS)
      : null,
    startup: smallCompany(entity?.size),
  };
}

/** True when there is at least one grounded finding beyond name and company. */
export function hasTipMaterial(g: Pick<Grounding, "siteFacts" | "contactWebText" | "brief">): boolean {
  return g.siteFacts.length > 0 || !!g.contactWebText;
}

/* ------------------------------- Prompt ------------------------------- */

export interface PriorEmail {
  step: number;
  subject: string;
  body: string;
  sentAt: Date | null;
}

const BUILT_IN_SHAPE: Record<EmailKind, string> = {
  first:
    "Shape: open on the one grounded finding (the tip), say in one sentence why it matters to someone in their role, say what you do about it in plain words, end with the ask in one short line.",
  follow_up:
    "Shape: a short note in the same thread that adds one new thing the earlier emails did not have (a different angle, one proof point, or a simpler ask). Never just bump the thread.",
  breakup:
    "Shape: the last note. Say plainly you will stop writing about this, leave one easy way back, ask for nothing heavy. Gracious, no guilt.",
  reply: "Shape: answer what they said first, then one next step.",
  lead_answer: "Shape: answer their question first, then one next step.",
};

export interface PromptInput {
  grounding: Grounding;
  kind: EmailKind;
  step: number;
  thread: PriorEmail[];
  playbooks: Playbook[];
  requireTip: boolean;
  violations?: StyleViolation[] | null;
  previous?: { subject: string; body: string } | null;
}

/** Pure: the full writer prompt. Web text is fenced; operator text is labelled. */
export function buildWriterPrompt(p: PromptInput): string {
  const g = p.grounding;
  const sections: string[] = [];
  sections.push(
    `You write one ${p.kind === "first" ? "first cold email" : p.kind === "breakup" ? "closing (last) email" : "follow-up email"} for Scalar, a CRM that runs outbound for its user. The reader is a real person. Write like a thoughtful peer: plain, specific, short.`,
  );
  sections.push(
    "HARD RULE: use only the facts given below. Never invent a fact, number, customer, event, mutual connection or compliment. If a fact is not below, it does not exist. Prefer saying less over guessing.",
  );
  sections.push(UNTRUSTED_INSTRUCTION);

  sections.push(
    `# The reader (from the CRM)\n${g.crmFacts.length ? wrapUntrusted("CRM details", g.crmFacts.join("\n")) : "(only an email address on file)"}`,
  );
  if (g.siteFacts.length) {
    sections.push(
      `# What Scalar found about their company\n${wrapUntrusted("site facts", g.siteFacts.map((f) => `- ${f.text}`).join("\n"))}`,
    );
  }
  if (g.contactWebText)
    sections.push(
      `# About the reader (from enrichment)\n${wrapUntrusted("contact enrichment", g.contactWebText)}`,
    );

  sections.push(
    `# What the sender sells\n${groundingRule} Use a reviewed statement verbatim as its own sentence. Preserve punctuation and scope, or omit the claim.\n${g.productContext ? wrapUntrusted("sales knowledge", g.productContext) : "(not described: keep the pitch to one general line about helping with the finding)"}`,
  );
  sections.push(`# The ask\n${offerPromptText(g.offer)}`);
  if (g.brief)
    sections.push(
      `# Campaign brief from the sender\n${wrapUntrusted("campaign context", g.brief.slice(0, 4000))}`,
    );

  if (p.thread.length) {
    sections.push(
      `# Earlier emails in this thread (already sent, oldest first)\n${wrapUntrusted(
        "sent correspondence",
        p.thread
          .map(
            (e) =>
              `[step ${e.step + 1}${e.sentAt ? `, sent ${e.sentAt.toISOString().slice(0, 10)}` : ""}] subject: ${e.subject}\n${e.body}`,
          )
          .join("\n\n"),
      )}`,
    );
  }

  if (p.playbooks.length) sections.push(`# Playbooks to draw on\n${playbooksPromptText(p.playbooks)}`);

  sections.push(
    g.emailRules
      ? `# The sender's own email shape (replaces the default shape; the style rules below still apply)\n${g.emailRules}`
      : `# Shape\n${BUILT_IN_SHAPE[p.kind]}`,
  );
  sections.push(
    `# Style rules (checked by code; a draft that breaks one is rejected)\n${styleRulesText(p.kind)}`,
  );
  sections.push(
    "Do not add a signature, a sign-off name, an unsubscribe line or a postal address: Scalar appends those. A greeting line with their first name is fine.",
  );

  if (p.kind === "first") {
    sections.push(
      p.requireTip
        ? "tip: the single specific grounded finding the email is built on, quoted from the facts above. If there is no such finding, set tip to null and leave subject and body empty: no email will be sent."
        : "tip: the single specific grounded finding the email is built on, or null if there is none (then write a short, honest email from the role and company only).",
    );
  } else {
    sections.push("tip: the new thing this follow-up adds, or null.");
  }
  sections.push(
    "whyPicked: one or two sentences for the sender, facts only, on why this person fits. No praise, no guesses.",
  );

  if (p.violations?.length && p.previous) {
    sections.push(
      `# Your previous draft broke these rules. Rewrite it so it passes every rule, keeping what was good.\n${describeViolations(p.violations)}\n\n${wrapUntrusted("previous draft", p.previous.subject + "\n" + p.previous.body)}`,
    );
  }
  return sections.join("\n\n");
}

const draftSchema = z.object({
  tip: z.string().nullable().describe("The one grounded finding the email is built on, or null"),
  whyPicked: z.string().describe("One or two sentences, facts only"),
  subject: z.string().describe("Short subject line"),
  body: z.string().describe("Plain text email body, no signature"),
});
export type WriterDraft = z.infer<typeof draftSchema>;

/** Follow-ups stay in the thread: the subject is the first email's, as a reply. */
export function threadSubject(thread: PriorEmail[], fallback: string): string {
  const first = thread.find((e) => e.step === 0) ?? thread[0];
  if (!first) return fallback;
  return /^re\s*:/i.test(first.subject) ? first.subject : `Re: ${first.subject}`;
}

/**
 * Humanizer edit: accepted only when it passes the style check and grows the
 * body by at most two words; otherwise the original stays.
 */
export function acceptHumanized(
  original: WriterDraft,
  edited: string,
  kind: EmailKind,
  knowledge?: string | null,
): WriterDraft {
  const next = { ...original, body: edited.trim() };
  if (!next.body || !preservesEvidence(original.body, next.body, knowledge)) return original;
  if (countWords(next.body) > countWords(original.body) + 2) return original;
  if (lintEmail(next, kind).length) return original;
  return next;
}

async function humanize(draft: WriterDraft, kind: EmailKind, knowledge: string | null): Promise<WriterDraft> {
  try {
    const { object } = await generateObject({
      model: openai(MODEL),
      schema: z.object({ body: z.string() }),
      prompt: `${UNTRUSTED_INSTRUCTION}\nEdit this email so it reads like a busy person wrote it by hand: vary sentence length, cut stiff or formal wording, keep every fact and the ask exactly. Do not add facts. Do not make it longer by more than two words. Keep claims and all sentences containing numbers verbatim. Plain text, no dashes, no exclamation marks.\n\n${wrapUntrusted("draft", draft.body)}`,
    });
    return acceptHumanized(draft, object.body, kind, knowledge);
  } catch {
    console.error("Style edit unavailable. Keeping the original draft.");
    return draft;
  }
}

export interface WriteOutcome {
  /** The passing draft, or null. */
  draft: WriterDraft | null;
  /** Why no draft: no_tip | unusable. */
  reason?: "no_tip" | "unusable";
  violations: StyleViolation[];
  attempts: number;
}

class NoTip extends Error {}

/** Write one email (no persistence, no credits): generate, lint, one rewrite, humanize. */
export async function composeEmail(input: {
  grounding: Grounding;
  kind: EmailKind;
  step: number;
  thread: PriorEmail[];
  playbooks: Playbook[];
  requireTip: boolean;
  humanizer: boolean;
}): Promise<WriteOutcome> {
  if (!process.env.OPENAI_API_KEY) throw new OpError("Email writing needs OPENAI_API_KEY", 501);
  if (input.kind === "first" && input.requireTip && !hasTipMaterial(input.grounding)) {
    return { draft: null, reason: "no_tip", violations: [], attempts: 0 };
  }
  let result;
  try {
    result = await rewriteOnce<WriterDraft>(async (violations, previous) => {
      const { object } = await generateObject({
        model: openai(MODEL),
        schema: draftSchema,
        prompt: buildWriterPrompt({ ...input, violations, previous }),
      });
      // A missing tip is not a style problem: no retry, no email.
      if (input.kind === "first" && input.requireTip && !object.tip?.trim()) throw new NoTip();
      const subject = input.step > 0 ? threadSubject(input.thread, object.subject) : object.subject.trim();
      return { ...object, subject, body: object.body.trim() };
    }, input.kind);
  } catch (e) {
    if (e instanceof NoTip) return { draft: null, reason: "no_tip", violations: [], attempts: 1 };
    throw e;
  }
  if (!result.draft)
    return { draft: null, reason: "unusable", violations: result.violations, attempts: result.attempts };
  const draft = input.humanizer
    ? await humanize(result.draft, input.kind, input.grounding.productContext)
    : result.draft;
  return { draft, violations: [], attempts: result.attempts };
}

/* ---------------------------- Eligibility ---------------------------- */

export type BlockReason = "no_email" | "invalid_email" | "suppressed" | "low_fit" | "permission";

/** Pure: why this contact must not be written to, or null. */
export function contactBlockReason(
  contact: { email: string | null; emailStatus: string | null },
  suppressed: boolean,
  fitScore: number | null | undefined,
  minFitScore: number,
): BlockReason | null {
  if (!contact.email || !contact.email.includes("@")) return "no_email";
  if (
    (contact.emailStatus ?? "").toLowerCase() === "invalid" ||
    !/^[^@\s]+@[^@\s]+$/.test(contact.email.trim())
  )
    return "invalid_email";
  if (suppressed) return "suppressed";
  // An unscored company is not held back by the threshold; a scored one below it is.
  if (minFitScore > 0 && fitScore != null && fitScore < minFitScore) return "low_fit";
  return null;
}

export function outboundKindFor(kind: EmailKind): OutboundKind {
  return kind === "first" ? "COLD" : kind === "breakup" ? "BREAKUP" : "FOLLOW_UP";
}

/* -------------------------- Enrollment writing ------------------------ */

export type StepWriteResult =
  | { status: "written"; outboundId: string; step: number; kind: OutboundKind }
  | { status: "exists"; outboundId: string; step: number }
  | { status: "blocked"; reason: string }
  | { status: "stopped"; reason: "no_tip" | "write_failed" | BlockReason }
  | { status: "unusable"; attempts: number; violations: StyleViolation[] };

async function writingBlocked(
  tx: Prisma.TransactionClient,
  userId: string,
  contactId: string,
  email: string,
) {
  const blocked = await tx.suppression.findFirst({
    where: {
      userId,
      undoneAt: null,
      OR: [
        { kind: "EMAIL", value: normalizeEmail(email) },
        { kind: "DOMAIN", value: emailDomain(email) ?? "" },
      ],
    },
    select: { id: true },
  });
  return !!blocked || !!(await historyBlock(tx, userId, contactId));
}
async function stopEnrollment(where: Prisma.CampaignEnrollmentWhereInput, reason: string) {
  const stopped = await prisma.campaignEnrollment.updateMany({
    where,
    data: { status: "STOPPED", stopReason: reason, nextDueAt: null },
  });
  return stopped.count === 1;
}

/**
 * Write the draft for one enrollment step and put it in the Outbox. The
 * scheduler decides which step is due; this re-checks every guard anyway
 * (enrollment active, previous step SENT, no draft for this step yet, contact
 * still eligible) so a direct call can never skip ahead.
 */
export async function writeStepForEnrollment(
  userId: string,
  enrollmentId: string,
  opts: {
    caller?: Caller;
    step: number;
    expected?: { updatedAt: Date; campaignAt: Date; lastOfferedAt: Date };
    scheduled?: boolean;
    notBefore?: Date | null;
    createdBy?: string;
    settings?: OutreachSettings;
  },
): Promise<StepWriteResult> {
  const enrollment = await prisma.campaignEnrollment.findFirst({
    where: { id: enrollmentId, userId, contact: { userId }, campaign: { userId } },
    include: {
      campaign: {
        select: {
          id: true,
          status: true,
          brief: true,
          sequenceLength: true,
          revision: true,
          updatedAt: true,
        },
      },
      contact: {
        select: { id: true, email: true, emailStatus: true, entity: { select: { fitScore: true } } },
      },
    },
  });
  if (!enrollment) throw new OpError("Enrollment not found", 404);
  if (enrollment.status !== "ACTIVE") return { status: "blocked", reason: "enrollment_not_active" };
  if (
    opts.expected &&
    (+enrollment.updatedAt !== +opts.expected.updatedAt ||
      +enrollment.campaign.updatedAt !== +opts.expected.campaignAt ||
      enrollment.lastOfferedAt?.getTime() !== +opts.expected.lastOfferedAt)
  )
    return { status: "blocked", reason: "enrollment_changed" };
  if (
    enrollment.campaign.status === "ARCHIVED" ||
    (opts.scheduled && enrollment.campaign.status !== "ACTIVE")
  ) {
    return { status: "blocked", reason: "campaign_not_active" };
  }
  const where = {
    id: enrollment.id,
    userId,
    updatedAt: enrollment.updatedAt,
    status: "ACTIVE" as const,
    ...(opts.expected ? { lastOfferedAt: opts.expected.lastOfferedAt } : {}),
    campaign: {
      userId,
      revision: enrollment.campaign.revision,
      status: enrollment.campaign.status,
      updatedAt: enrollment.campaign.updatedAt,
    },
    contact: { userId, email: enrollment.contact.email, emailStatus: enrollment.contact.emailStatus },
  };
  const settings = opts.settings ?? (await getOutreachSettings(userId));
  const length = settings.followUps ? Math.max(1, enrollment.campaign.sequenceLength) : 1;
  const step = opts.step;
  if (step < 0 || step >= length) return { status: "blocked", reason: "step_out_of_range" };

  const rows = await prisma.outboundEmail.findMany({
    where: { userId, enrollmentId },
    orderBy: { step: "asc" },
    select: {
      id: true,
      step: true,
      status: true,
      subject: true,
      body: true,
      sentAt: true,
      providerMessageId: true,
      threadId: true,
    },
  });
  const existing = rows.find((r) => r.step === step);
  if (existing) return { status: "exists", outboundId: existing.id, step };
  if (step > 0 && !rows.some((r) => r.step === step - 1 && r.status === "SENT")) {
    return { status: "blocked", reason: "previous_step_not_sent" };
  }

  const contact = enrollment.contact;
  const sup = contact.email ? await isSuppressed(userId, contact.email) : { suppressed: false };
  const block =
    contactBlockReason(contact, sup.suppressed, contact.entity?.fitScore, settings.minFitScore) ??
    ((await historyBlock(prisma, userId, contact.id)) ? "permission" : null);
  if (block) {
    const reason = block === "suppressed" ? (/bounce/i.test(sup.reason ?? "") ? "bounce" : "opt_out") : block;
    if (!(await stopEnrollment(where, reason))) return { status: "blocked", reason: "enrollment_changed" };
    return { status: "stopped", reason: block };
  }

  return withCredits(
    userId,
    "email_draft",
    async (pay) => {
      const kind = kindForStep(step, length);
      const grounding = await loadGrounding(userId, contact.id, {
        settings,
        brief: enrollment.campaign.brief,
      });
      const custom = await getCustomPlaybooks(userId);
      const playbooks = selectPlaybooks({
        kind,
        signalCodes: grounding.signalCodes,
        startup: grounding.startup,
        hasFacts: grounding.siteFacts.length > 0,
        custom,
      });
      const thread: PriorEmail[] = rows
        .filter((r) => r.status === "SENT" && r.step < step)
        .map((r) => ({ step: r.step, subject: r.subject, body: r.body, sentAt: r.sentAt }));

      const out = await composeEmail({
        grounding,
        kind,
        step,
        thread,
        playbooks,
        requireTip: settings.requireTip,
        humanizer: settings.humanizer,
      });

      if (out.reason === "no_tip") {
        if (!(await stopEnrollment(where, "no_tip")))
          return { status: "blocked", reason: "enrollment_changed" };
        return { status: "stopped", reason: "no_tip" };
      }
      if (!out.draft) {
        const attempts = enrollment.writeAttempts + 1;
        if (attempts >= MAX_WRITE_ATTEMPTS) {
          await prisma.campaignEnrollment.updateMany({
            where,
            data: { writeAttempts: attempts, status: "STOPPED", stopReason: "write_failed", nextDueAt: null },
          });
          return { status: "stopped", reason: "write_failed" };
        }
        await prisma.campaignEnrollment.updateMany({ where, data: { writeAttempts: attempts } });
        return { status: "unusable", attempts, violations: out.violations };
      }

      const last = [...thread].reverse()[0];
      const lastRow = last ? rows.find((r) => r.step === last.step) : undefined;
      const whyPicked = out.draft.whyPicked.trim().slice(0, 600) || enrollment.whyPicked;
      const draft = out.draft;
      const created = await prisma.$transaction(async (tx) => {
        if (opts.caller) {
          if (opts.caller.userId !== userId) throw new OpError("Use the active campaign workspace.", 403);
          await campaignAuthority(tx, opts.caller);
        }
        // A campaign can change while the model is composing. Take a shared
        // lock before committing the draft, in the same order as archive.
        const [current] = await tx.$queryRaw<{ revision: number }[]>`SELECT revision FROM campaigns
        WHERE "userId"=${userId} AND id=${enrollment.campaign.id} FOR SHARE`;
        if (
          current?.revision !== enrollment.campaign.revision ||
          (await writingBlocked(tx, userId, contact.id, contact.email!))
        )
          return null;
        const accepted = await tx.campaignEnrollment.updateMany({
          where: { ...where, outbound: { none: { step } } },
          data: {
            nextStep: step,
            nextDueAt: null,
            writeAttempts: 0,
            ...(step === 0 ? { whyPicked } : {}),
          },
        });
        if (accepted.count !== 1) return null;
        return tx.outboundEmail.create({
          data: {
            userId,
            contactId: contact.id,
            campaignId: enrollment.campaign.id,
            enrollmentId: enrollment.id,
            kind: outboundKindFor(kind),
            step,
            status: "PENDING_APPROVAL",
            toAddr: contact.email!,
            subject: draft.subject,
            body: draft.body,
            whyPicked,
            notBefore: opts.notBefore ?? null,
            threadId: lastRow?.threadId ?? null,
            inReplyTo: lastRow?.providerMessageId ?? null,
            createdBy: opts.createdBy ?? "scalar",
          },
          select: { id: true },
        });
      });
      if (!created) return { status: "blocked", reason: "enrollment_changed" };
      await pay({ ref: created.id });
      return { status: "written", outboundId: created.id, step, kind: outboundKindFor(kind) };
    },
    { requestKey: `enrollment:${enrollment.id}:${step}` },
  );
}

/* ---------------------- One-off drafts and previews -------------------- */

export interface DraftView {
  id?: string;
  subject: string;
  body: string;
  tip: string | null;
  whyPicked: string;
  alreadyExisted?: boolean;
}

/**
 * write_email: a first email for one contact into the Outbox. With a campaign
 * the contact must be enrolled and the next due step is written; without one
 * a standalone COLD draft is made (idempotent: a pending one is returned).
 */
export async function writeEmailForContact(
  userId: string,
  contactId: string,
  opts: { caller: Caller; campaignId?: string; brief?: string; createdBy?: string },
): Promise<DraftView | StepWriteResult> {
  if (opts.caller.userId !== userId) throw new OpError("Use the active campaign workspace.", 403);
  await prisma.$transaction((tx) => campaignAuthority(tx, opts.caller));
  if (opts.campaignId) {
    const enrollment = await prisma.campaignEnrollment.findFirst({
      where: { userId, campaignId: opts.campaignId, contactId },
      select: { id: true, nextStep: true },
    });
    if (!enrollment) throw new OpError("Enroll the contact in this campaign first (enroll_contacts).", 400);
    const sent = await prisma.outboundEmail.findMany({
      where: { userId, enrollmentId: enrollment.id, status: "SENT" },
      select: { step: true },
    });
    const step = sent.length ? Math.max(...sent.map((s) => s.step)) + 1 : 0;
    return writeStepForEnrollment(userId, enrollment.id, {
      step,
      caller: opts.caller,
      createdBy: opts.createdBy,
    });
  }

  // Derive a stable attempt from the last persisted draft. Independent
  // clients share this key until a distinct draft has been committed.
  // A closed draft allows a new attempt. A live or uncertain draft blocks it.
  const standalone = { userId, contactId, campaignId: null, kind: "COLD" as const };
  const newest = [{ createdAt: "desc" as const }, { id: "desc" as const }];
  const latest = await prisma.outboundEmail.findFirst({
    where: standalone,
    orderBy: newest,
    select: { id: true },
  });
  const active = {
    ...standalone,
    status: {
      in: ["PENDING_APPROVAL", "HELD", "APPROVED", "SENDING", "MAYBE_SENT"] satisfies OutboundStatus[],
    },
  };
  const pending = await prisma.outboundEmail.findFirst({
    where: active,
    orderBy: newest,
    select: { id: true, subject: true, body: true, whyPicked: true, status: true },
  });
  if (pending && pending.status !== "PENDING_APPROVAL")
    throw new OpError("Another draft is open. Check the Outbox first.", 409);
  if (pending)
    return {
      id: pending.id,
      subject: pending.subject,
      body: pending.body,
      tip: null,
      whyPicked: pending.whyPicked ?? "",
      alreadyExisted: true,
    };
  const requestKey = "one-off:" + JSON.stringify([contactId, latest?.id ?? null]);

  const settings = await getOutreachSettings(userId);
  const contact = await prisma.contact.findFirst({
    where: { id: contactId, userId },
    select: { id: true, email: true, emailStatus: true, entity: { select: { fitScore: true } } },
  });
  if (!contact) throw new OpError("Contact not found", 404);
  const sup = contact.email ? await isSuppressed(userId, contact.email) : { suppressed: false };
  const block =
    contactBlockReason(contact, sup.suppressed, contact.entity?.fitScore, settings.minFitScore) ??
    ((await historyBlock(prisma, userId, contact.id)) ? "permission" : null);
  if (block) throw new OpError(`Not writing to this contact: ${block.replace(/_/g, " ")}.`, 409);

  return withCredits(
    userId,
    "email_draft",
    async (pay) => {
      const grounding = await loadGrounding(userId, contactId, { settings, brief: opts.brief ?? null });
      const playbooks = selectPlaybooks({
        kind: "first",
        signalCodes: grounding.signalCodes,
        startup: grounding.startup,
        hasFacts: grounding.siteFacts.length > 0,
        custom: await getCustomPlaybooks(userId),
      });
      const out = await composeEmail({
        grounding,
        kind: "first",
        step: 0,
        thread: [],
        playbooks,
        requireTip: settings.requireTip,
        humanizer: settings.humanizer,
      });
      if (out.reason === "no_tip")
        throw new OpError(
          "Nothing grounded to write about for this contact yet (no tip). Enrich the company or analyze its site first.",
          422,
        );
      if (!out.draft)
        throw new OpError(
          `The draft failed the style rules twice: ${out.violations.map((v) => v.code).join(", ")}`,
          422,
        );

      const draft = out.draft;
      const created = await campaignWrite(opts.caller, null, async (tx) => {
        const [current] = await tx.$queryRaw<{ email: string | null; emailStatus: string | null }[]>`
        SELECT email,"emailStatus" FROM contacts WHERE "userId"=${userId} AND id=${contactId} FOR UPDATE`;
        if (!current || current.email !== contact.email || current.emailStatus !== contact.emailStatus)
          throw new OpError("Contact changed. Review the current recipient.", 409);
        const prior = await tx.outboundEmail.findFirst({ where: active, select: { id: true } });
        const last = await tx.outboundEmail.findFirst({
          where: standalone,
          orderBy: newest,
          select: { id: true },
        });
        if (prior || last?.id !== latest?.id)
          throw new OpError("The Outbox changed. Check it before writing again.", 409);
        if (await writingBlocked(tx, userId, contactId, contact.email!))
          throw new OpError("Check contact permissions before writing.", 409);
        return tx.outboundEmail.create({
          data: {
            userId,
            contactId,
            kind: "COLD",
            step: 0,
            status: "PENDING_APPROVAL",
            toAddr: contact.email!,
            subject: draft.subject,
            body: draft.body,
            whyPicked: draft.whyPicked.slice(0, 600),
            createdBy: opts.createdBy ?? "scalar",
          },
          select: { id: true },
        });
      });
      await pay({ ref: created.id });
      return {
        id: created.id,
        subject: out.draft.subject,
        body: out.draft.body,
        tip: out.draft.tip,
        whyPicked: out.draft.whyPicked,
      };
    },
    { requestKey },
  );
}

/** A sample first email for an offer (nothing saved). Uses a real contact when given or available. */
export async function previewDraft(
  userId: string,
  input: { offer?: Offer | null; contactId?: string },
): Promise<DraftView & { contactId: string | null; violations: StyleViolation[] }> {
  if (!process.env.OPENAI_API_KEY) throw new OpError("Email previews need OPENAI_API_KEY", 501);
  const settings = await getOutreachSettings(userId);
  let contactId = input.contactId ?? null;
  if (!contactId) {
    const sample = await prisma.contact.findFirst({
      where: { userId, email: { not: null }, entityId: { not: null } },
      orderBy: { updatedAt: "desc" },
      select: { id: true },
    });
    contactId = sample?.id ?? null;
  }
  return withCredits(userId, "email_draft", async (pay) => {
    const offer = input.offer ?? (await getOffer(userId));

    let grounding: Grounding;
    if (contactId) {
      grounding = { ...(await loadGrounding(userId, contactId, { settings })), offer };
    } else {
      const productContext = await writerKnowledge(userId);
      grounding = {
        contact: {
          id: "sample",
          name: null,
          email: null,
          emailStatus: null,
          title: null,
          company: null,
          location: null,
          notes: null,
          enrichment: null,
        },
        entity: null,
        crmFacts: [
          "(sample: no contact yet; write a short, honest example for a typical buyer of this product, inventing no facts about them)",
        ],
        siteFacts: [],
        contactWebText: null,
        signalCodes: [],
        productContext,
        offer,
        brief: null,
        emailRules: settings.emailRules?.trim()
          ? settings.emailRules.trim().slice(0, MAX_EMAIL_RULES_CHARS)
          : null,
        startup: false,
      };
    }
    const playbooks = selectPlaybooks({
      kind: "first",
      signalCodes: grounding.signalCodes,
      startup: grounding.startup,
      hasFacts: grounding.siteFacts.length > 0,
    });
    const out = await composeEmail({
      grounding,
      kind: "first",
      step: 0,
      thread: [],
      playbooks,
      requireTip: false,
      humanizer: settings.humanizer,
    });
    if (!out.draft) {
      return { subject: "", body: "", tip: null, whyPicked: "", contactId, violations: out.violations };
    }
    await pay({ ref: "preview" });
    return {
      subject: out.draft.subject,
      body: out.draft.body,
      tip: out.draft.tip,
      whyPicked: out.draft.whyPicked,
      contactId,
      violations: [],
    };
  });
}
