// Campaigns: the ops layer (Card 0020, gap row 3). userId-first, ownership
// checked, OpError on refusal, same convention as crm-operations.ts. REST
// routes, MCP tools and the scheduler all call these.
//
// Agents may create campaigns (as DRAFT), enroll, unenroll and pause. Making a
// campaign ACTIVE (which starts drafting and, with autopilot, sending) is a
// human decision: setCampaignStatus refuses ACTIVE unless actor is "human",
// and only the human-session REST route passes that.

import { z } from "zod";
import {cancellation,reversible} from "./suppression-operations";
import { prisma } from "@/lib/prisma";
import type { CampaignStatus } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { getOutreachSettings } from "@/lib/outreach/settings";
import { emailDomain, normalizeEmail } from "@/lib/outreach/suppression";

export const MAX_SEQUENCE_LENGTH = 6;
export const MAX_PER_COMPANY = 2;
export const MAX_ENROLL_PER_CALL = 500;

export const campaignInput = z.object({
  name: z.string().trim().min(1).max(200),
  brief: z.string().trim().max(10000).nullable().optional(),
  sequenceLength: z.number().int().min(1).max(MAX_SEQUENCE_LENGTH).optional(),
  followUpDays: z.array(z.number().int().min(1).max(60)).max(MAX_SEQUENCE_LENGTH - 1).optional(),
  segmentId: z.string().max(100).nullable().optional(),
});
export type CampaignInput = z.infer<typeof campaignInput>;
export const campaignPatch = campaignInput.partial();
export type CampaignPatch = z.infer<typeof campaignPatch>;

async function assertCampaign(userId: string, id: string) {
  const c = await prisma.campaign.findFirst({ where: { id, userId } });
  if (!c) throw new OpError("Campaign not found", 404);
  return c;
}

async function assertSegment(userId: string, segmentId: string | null | undefined) {
  if (!segmentId) return;
  const seg = await prisma.segment.findFirst({ where: { id: segmentId, userId }, select: { id: true } });
  if (!seg) throw new OpError("Segment not found", 404);
}

/** Follow-up gaps padded to the sequence: one gap per follow-up step. */
export function normalizeFollowUpDays(days: number[], sequenceLength: number): number[] {
  const need = Math.max(0, sequenceLength - 1);
  const out = days.slice(0, need);
  const fill = out[out.length - 1] ?? 3;
  while (out.length < need) out.push(fill);
  return out;
}

/* -------------------------------- CRUD -------------------------------- */

export async function listCampaigns(userId: string, opts: { includeArchived?: boolean } = {}) {
  const campaigns = await prisma.campaign.findMany({
    where: { userId, ...(opts.includeArchived ? {} : { status: { not: "ARCHIVED" } }) },
    orderBy: { createdAt: "desc" },
    take: 200,
    select: {
      id: true, name: true, status: true, segmentId: true, sequenceLength: true, followUpDays: true,
      createdAt: true, updatedAt: true, _count: { select: { enrollments: true } },
    },
  });
  return campaigns.map(({ _count, ...c }) => ({ ...c, enrolled: _count.enrollments }));
}

export async function getCampaign(userId: string, id: string) {
  const campaign = await assertCampaign(userId, id);
  const stats = await campaignStats(userId, id);
  return { ...campaign, stats };
}

export async function createCampaign(userId: string, input: CampaignInput) {
  const data = campaignInput.parse(input);
  await assertSegment(userId, data.segmentId);
  const settings = await getOutreachSettings(userId);
  const sequenceLength = data.sequenceLength ?? settings.sequenceLength;
  return prisma.campaign.create({
    data: {
      userId,
      name: data.name,
      brief: data.brief ?? null,
      segmentId: data.segmentId ?? null,
      sequenceLength,
      followUpDays: normalizeFollowUpDays(data.followUpDays ?? settings.followUpDays, sequenceLength),
      status: "DRAFT",
    },
  });
}

export async function updateCampaign(userId: string, id: string, patch: CampaignPatch) {
  const data = campaignPatch.parse(patch);
  const cur = await assertCampaign(userId, id);
  if (cur.status === "ARCHIVED") throw new OpError("This campaign is archived.", 409);
  if (data.segmentId !== undefined) await assertSegment(userId, data.segmentId);
  const sequenceLength = data.sequenceLength ?? cur.sequenceLength;
  const followUpDays =
    data.followUpDays !== undefined || data.sequenceLength !== undefined
      ? normalizeFollowUpDays(data.followUpDays ?? cur.followUpDays, sequenceLength)
      : undefined;
  return prisma.campaign.update({
    where: { id },
    data: {
      ...(data.name !== undefined ? { name: data.name } : {}),
      ...(data.brief !== undefined ? { brief: data.brief } : {}),
      ...(data.segmentId !== undefined ? { segmentId: data.segmentId } : {}),
      ...(data.sequenceLength !== undefined ? { sequenceLength } : {}),
      ...(followUpDays ? { followUpDays } : {}),
    },
  });
}

export type StatusActor = "human" | "agent";

/**
 * Change a campaign's status. Agents may only pause. ACTIVE (and resuming a
 * paused campaign) needs a human; archiving cancels its unsent drafts.
 */
export async function setCampaignStatus(userId: string, id: string, status: CampaignStatus, actor: StatusActor) {
  const cur = await assertCampaign(userId, id);
  if (actor !== "human" && status !== "PAUSED") {
    throw new OpError("Agents can pause a campaign; activating, resuming or archiving needs a person in the app.", 403);
  }
  if (cur.status === "ARCHIVED" && status !== "ARCHIVED") throw new OpError("This campaign is archived.", 409);
  if (status === "PAUSED" && cur.status !== "ACTIVE" && cur.status !== "PAUSED") {
    throw new OpError("Only an active campaign can be paused.", 409);
  }
  const updated = await prisma.campaign.update({ where: { id }, data: { status } });
  if (status === "ARCHIVED") {
    await prisma.outboundEmail.updateMany({
      where: { userId, campaignId: id, ...reversible },
      data: cancellation("Campaign archived."),
    });
    await prisma.campaignEnrollment.updateMany({
      where: { userId, campaignId: id, status: "ACTIVE" },
      data: { status: "STOPPED", stopReason: "manual", nextDueAt: null },
    });
  }
  return updated;
}

/* ------------------------------ Enrollment ---------------------------- */

export interface EnrollCandidate {
  id: string;
  email: string | null;
  emailStatus: string | null;
  entityId: string | null;
}

export type EnrollSkipReason = "not_found" | "no_email" | "invalid_email" | "suppressed" | "already_enrolled" | "company_cap";

/** The company a contact belongs to for the per-company cap: its entity, else its email domain. */
export function companyKey(c: { entityId: string | null; email: string | null }): string | null {
  if (c.entityId) return `e:${c.entityId}`;
  const d = c.email ? emailDomain(c.email) : null;
  return d ? `d:${d}` : null;
}

/**
 * Pure: decide who gets enrolled. `activeByCompany` counts ACTIVE enrollments
 * already in the campaign per companyKey; the batch adds to it as it goes.
 */
export function filterEnrollment(
  candidates: EnrollCandidate[],
  ctx: {
    suppressedEmails: Set<string>;
    suppressedDomains: Set<string>;
    alreadyEnrolled: Set<string>;
    activeByCompany: Map<string, number>;
    perCompany?: number;
  },
): { enroll: EnrollCandidate[]; skipped: { contactId: string; reason: EnrollSkipReason }[] } {
  const cap = ctx.perCompany ?? MAX_PER_COMPANY;
  const counts = new Map(ctx.activeByCompany);
  const enroll: EnrollCandidate[] = [];
  const skipped: { contactId: string; reason: EnrollSkipReason }[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    const skip = (reason: EnrollSkipReason) => skipped.push({ contactId: c.id, reason });
    if (!c.email || !c.email.includes("@")) { skip("no_email"); continue; }
    if ((c.emailStatus ?? "").toLowerCase() === "invalid") { skip("invalid_email"); continue; }
    const email = normalizeEmail(c.email);
    const domain = emailDomain(email);
    if (ctx.suppressedEmails.has(email) || (domain && ctx.suppressedDomains.has(domain))) { skip("suppressed"); continue; }
    if (ctx.alreadyEnrolled.has(c.id)) { skip("already_enrolled"); continue; }
    const key = companyKey(c);
    if (key) {
      const n = counts.get(key) ?? 0;
      if (n >= cap) { skip("company_cap"); continue; }
      counts.set(key, n + 1);
    }
    enroll.push(c);
  }
  return { enroll, skipped };
}

export async function enrollContacts(
  userId: string,
  campaignId: string,
  input: { contactIds?: string[]; fromSegment?: boolean },
) {
  const campaign = await assertCampaign(userId, campaignId);
  if (campaign.status === "ARCHIVED") throw new OpError("This campaign is archived.", 409);

  let ids = [...new Set(input.contactIds ?? [])];
  if (input.fromSegment) {
    if (!campaign.segmentId) throw new OpError("This campaign has no segment; pass contactIds.", 400);
    const members = await prisma.contactSegment.findMany({
      where: { segmentId: campaign.segmentId, contact: { userId } },
      select: { contactId: true },
      take: MAX_ENROLL_PER_CALL,
    });
    ids = [...new Set([...ids, ...members.map((m) => m.contactId)])];
  }
  if (ids.length === 0) throw new OpError("No contacts to enroll.", 400);
  if (ids.length > MAX_ENROLL_PER_CALL) throw new OpError(`At most ${MAX_ENROLL_PER_CALL} contacts per call.`, 400);

  const contacts = await prisma.contact.findMany({
    where: { userId, id: { in: ids } },
    select: { id: true, email: true, emailStatus: true, entityId: true },
  });
  const found = new Set(contacts.map((c) => c.id));
  const notFound = ids.filter((id) => !found.has(id)).map((contactId) => ({ contactId, reason: "not_found" as const }));

  const emails = [...new Set(contacts.map((c) => (c.email ? normalizeEmail(c.email) : null)).filter((e): e is string => !!e))];
  const domains = [...new Set(emails.map(emailDomain).filter((d): d is string => !!d))];
  const [suppressions, existing, active] = await Promise.all([
    emails.length
      ? prisma.suppression.findMany({
          where: {
            userId,
            undoneAt: null,
            OR: [{ kind: "EMAIL", value: { in: emails } }, { kind: "DOMAIN", value: { in: domains } }],
          },
          select: { kind: true, value: true },
        })
      : Promise.resolve([]),
    prisma.campaignEnrollment.findMany({
      where: { userId, campaignId, contactId: { in: contacts.map((c) => c.id) } },
      select: { contactId: true },
    }),
    prisma.campaignEnrollment.findMany({
      where: { userId, campaignId, status: "ACTIVE" },
      select: { contact: { select: { entityId: true, email: true } } },
    }),
  ]);

  const activeByCompany = new Map<string, number>();
  for (const a of active) {
    const key = companyKey(a.contact);
    if (key) activeByCompany.set(key, (activeByCompany.get(key) ?? 0) + 1);
  }
  const { enroll, skipped } = filterEnrollment(contacts, {
    suppressedEmails: new Set(suppressions.filter((s) => s.kind === "EMAIL").map((s) => s.value)),
    suppressedDomains: new Set(suppressions.filter((s) => s.kind === "DOMAIN").map((s) => s.value)),
    alreadyEnrolled: new Set(existing.map((e) => e.contactId)),
    activeByCompany,
  });

  let enrolled = 0;
  if (enroll.length) {
    const res = await prisma.campaignEnrollment.createMany({
      data: enroll.map((c) => ({ userId, campaignId, contactId: c.id, status: "ACTIVE" as const, nextStep: 0 })),
      skipDuplicates: true,
    });
    enrolled = res.count;
  }
  return { enrolled, skipped: [...notFound, ...skipped] };
}

/** Stop one person's sequence and cancel any of their drafts not yet sent. */
export async function unenrollContact(userId: string, campaignId: string, contactId: string) {
  await assertCampaign(userId, campaignId);
  const enrollment = await prisma.campaignEnrollment.findFirst({ where: { userId, campaignId, contactId } });
  if (!enrollment) throw new OpError("That contact is not in this campaign.", 404);
  await prisma.campaignEnrollment.update({
    where: { id: enrollment.id },
    data: { status: "STOPPED", stopReason: "manual", nextDueAt: null },
  });
  const cancelled = await prisma.outboundEmail.updateMany({
    where: { userId, enrollmentId: enrollment.id, ...reversible },
    data: cancellation("Contact removed from this campaign."),
  });
  return { unenrolled: true, cancelledDrafts: cancelled.count };
}

export async function listEnrollments(userId: string, campaignId: string, opts: { status?: "ACTIVE" | "COMPLETED" | "STOPPED"; limit?: number } = {}) {
  await assertCampaign(userId, campaignId);
  return prisma.campaignEnrollment.findMany({
    where: { userId, campaignId, ...(opts.status ? { status: opts.status } : {}) },
    orderBy: { createdAt: "desc" },
    take: Math.min(Math.max(opts.limit ?? 100, 1), 500),
    select: {
      id: true, status: true, stopReason: true, nextStep: true, nextDueAt: true, whyPicked: true, writeAttempts: true, createdAt: true,
      contact: { select: { id: true, name: true, email: true, company: true } },
    },
  });
}

/* -------------------------------- Stats ------------------------------- */

export interface CampaignStats {
  enrolled: number;
  active: number;
  completed: number;
  stopped: number;
  written: number;
  waitingApproval: number;
  sent: number;
  replied: number;
  meetings: number;
  optedOut: number;
  bounced: number;
  noTip: number;
  writeFailed: number;
}

/** Pure: fold grouped counts into the stats shape. */
export function foldStats(
  byStatus: { status: string; count: number }[],
  byStop: { stopReason: string | null; count: number }[],
  byOutbound: { status: string; count: number }[],
): CampaignStats {
  const s = (rows: { status: string; count: number }[], k: string) => rows.find((r) => r.status === k)?.count ?? 0;
  const stop = (...keys: string[]) => byStop.filter((r) => r.stopReason && keys.includes(r.stopReason)).reduce((a, r) => a + r.count, 0);
  return {
    enrolled: byStatus.reduce((a, r) => a + r.count, 0),
    active: s(byStatus, "ACTIVE"),
    completed: s(byStatus, "COMPLETED"),
    stopped: s(byStatus, "STOPPED"),
    written: byOutbound.reduce((a, r) => a + r.count, 0),
    waitingApproval: s(byOutbound, "PENDING_APPROVAL") + s(byOutbound, "HELD"),
    sent: s(byOutbound, "SENT"),
    replied: stop("reply", "reply_from_company", "meeting_booked"),
    meetings: stop("meeting_booked"),
    optedOut: stop("opt_out"),
    bounced: stop("bounce"),
    noTip: stop("no_tip"),
    writeFailed: stop("write_failed"),
  };
}

export async function campaignStats(userId: string, campaignId: string): Promise<CampaignStats> {
  const [byStatus, byStop, byOutbound] = await Promise.all([
    prisma.campaignEnrollment.groupBy({ by: ["status"], where: { userId, campaignId }, _count: { _all: true } }),
    prisma.campaignEnrollment.groupBy({ by: ["stopReason"], where: { userId, campaignId, stopReason: { not: null } }, _count: { _all: true } }),
    prisma.outboundEmail.groupBy({ by: ["status"], where: { userId, campaignId }, _count: { _all: true } }),
  ]);
  return foldStats(
    byStatus.map((r) => ({ status: r.status, count: r._count._all })),
    byStop.map((r) => ({ stopReason: r.stopReason, count: r._count._all })),
    byOutbound.map((r) => ({ status: r.status, count: r._count._all })),
  );
}

/* ------------------------------ Retry writes -------------------------- */

/**
 * Put enrollments the writer gave up on back in line: those stopped for
 * "no_tip" (nothing to write about yet) or "write_failed" (three unusable
 * drafts). Resets the attempt counter; the scheduler picks them up next run.
 */
export async function retryWrites(userId: string, input: { reason: "no_tip" | "write_failed"; campaignId?: string }) {
  if (input.campaignId) await assertCampaign(userId, input.campaignId);
  const res = await prisma.campaignEnrollment.updateMany({
    where: { userId, status: "STOPPED", stopReason: input.reason, ...(input.campaignId ? { campaignId: input.campaignId } : {}) },
    data: { status: "ACTIVE", stopReason: null, writeAttempts: 0, nextDueAt: new Date() },
  });
  return { requeued: res.count };
}
