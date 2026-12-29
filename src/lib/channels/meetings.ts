// Meetings and the calendar feed (Card 0020, gap row 52). recordMeeting is the
// one path that books: it stores the meeting, raises meeting.booked, stops the
// contact's active sequences (stopReason meeting_booked, waiting emails for
// them cancelled), and moves the contact's pipeline entries forward to
// REPLYING if they are behind it (never backward, never out of WON or LOST).

import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import type { PipelineStage } from "@/generated/prisma/client";
import { emitEvent } from "@/lib/outreach/events";
import { emitStageChanged } from "@/lib/channels/stage-events";

export const MEETING_SOURCES = ["manual", "agent", "reply_detected", "booking_link"] as const;
export type MeetingSource = (typeof MEETING_SOURCES)[number];
const MAX_RANGE_DAYS = 62;
const STAGE_ORDER: PipelineStage[] = ["NEW", "ENRICHED", "PROSPECTING", "ENGAGING", "REPLYING"];
export const MEETING_STAGE: PipelineStage = "REPLYING";

/* ------------------------------- Pure parts ------------------------------ */

/** The stage a booked meeting moves an entry to, or null to leave it alone. */
export function stageAfterMeeting(current: PipelineStage): PipelineStage | null {
  if (current === "WON" || current === "LOST") return null;
  return STAGE_ORDER.indexOf(current) < STAGE_ORDER.indexOf(MEETING_STAGE) ? MEETING_STAGE : null;
}

export function parseRange(from?: string | null, to?: string | null, now = new Date()): { from: Date; to: Date } {
  const f = from ? new Date(from) : new Date(now.getTime() - 7 * 86_400_000);
  const t = to ? new Date(to) : new Date(f.getTime() + 35 * 86_400_000);
  if (Number.isNaN(f.getTime()) || Number.isNaN(t.getTime())) throw new OpError("from and to must be dates (ISO 8601).", 400);
  if (t <= f) throw new OpError("to must be after from.", 400);
  if (t.getTime() - f.getTime() > MAX_RANGE_DAYS * 86_400_000) throw new OpError(`A range can be at most ${MAX_RANGE_DAYS} days.`, 400);
  return { from: f, to: t };
}

/* --------------------------------- Data ---------------------------------- */

const meetingSelect = { id: true, contactId: true, title: true, startsAt: true, endsAt: true, source: true, notes: true, createdAt: true } as const;

export async function listMeetings(userId: string, range: { from: Date; to: Date }) {
  const meetings = await prisma.meeting.findMany({
    where: { userId, startsAt: { gte: range.from, lt: range.to } },
    select: meetingSelect,
    orderBy: { startsAt: "asc" },
    take: 500,
  });
  const ids = [...new Set(meetings.map((m) => m.contactId).filter((x): x is string => !!x))];
  const contacts = ids.length
    ? await prisma.contact.findMany({ where: { userId, id: { in: ids } }, select: { id: true, name: true, company: true } })
    : [];
  const byId = new Map(contacts.map((c) => [c.id, c]));
  return meetings.map((m) => ({ ...m, contact: m.contactId ? (byId.get(m.contactId) ?? null) : null }));
}

/** Everything the calendar shows for a range: meetings plus emails waiting for their time. */
export async function calendarFeed(userId: string, range: { from: Date; to: Date }) {
  const [meetings, emails, steps] = await Promise.all([
    listMeetings(userId, range),
    prisma.outboundEmail.findMany({
      where: { userId, status: "APPROVED", notBefore: { gte: range.from, lt: range.to } },
      select: { id: true, notBefore: true, kind: true, subject: true, toAddr: true, campaignId: true, contact: { select: { id: true, name: true, company: true } } },
      orderBy: { notBefore: "asc" },
      take: 1000,
    }),
    prisma.campaignEnrollment.findMany({
      where: { userId, status: "ACTIVE", nextDueAt: { gte: range.from, lt: range.to } },
      select: { id: true, nextDueAt: true, nextStep: true, campaignId: true, campaign: { select: { name: true } }, contact: { select: { id: true, name: true, company: true } } },
      orderBy: { nextDueAt: "asc" },
      take: 1000,
    }),
  ]);
  const scheduledSends = [
    ...emails.map((e) => ({
      type: "email" as const,
      id: e.id,
      at: e.notBefore!,
      kind: e.kind,
      subject: e.subject,
      to: e.toAddr,
      campaignId: e.campaignId,
      contact: e.contact,
    })),
    ...steps.map((s) => ({
      type: "sequence_step" as const,
      id: s.id,
      at: s.nextDueAt!,
      step: s.nextStep,
      campaignId: s.campaignId,
      campaignName: s.campaign.name,
      contact: s.contact,
    })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
  return { meetings, scheduledSends };
}

function cleanMeeting(input: { title?: string; startsAt?: string | Date; endsAt?: string | Date | null; notes?: string | null }) {
  const out: { title?: string; startsAt?: Date; endsAt?: Date | null; notes?: string | null } = {};
  if (input.title !== undefined) {
    const t = input.title.trim();
    if (!t || t.length > 300) throw new OpError("A meeting title is 1 to 300 characters.", 400);
    out.title = t;
  }
  if (input.startsAt !== undefined) {
    const d = new Date(input.startsAt);
    if (Number.isNaN(d.getTime())) throw new OpError("startsAt must be a date.", 400);
    out.startsAt = d;
  }
  if (input.endsAt !== undefined) {
    const d = input.endsAt === null ? null : new Date(input.endsAt);
    if (d && Number.isNaN(d.getTime())) throw new OpError("endsAt must be a date.", 400);
    out.endsAt = d;
  }
  if (input.notes !== undefined) out.notes = input.notes?.slice(0, 10_000) ?? null;
  if (out.startsAt && out.endsAt && out.endsAt <= out.startsAt) throw new OpError("A meeting must end after it starts.", 400);
  return out;
}

/** Book a meeting (people and agents). See the file header for every side effect. */
export async function recordMeeting(
  userId: string,
  input: { title: string; startsAt: string | Date; endsAt?: string | Date | null; contactId?: string | null; notes?: string | null; source?: MeetingSource },
) {
  const source = input.source ?? "manual";
  if (!MEETING_SOURCES.includes(source)) throw new OpError(`source must be one of ${MEETING_SOURCES.join(", ")}`, 400);
  const v = cleanMeeting(input);
  if (!v.title || !v.startsAt) throw new OpError("A meeting needs a title and a start time.", 400);
  if (input.contactId) {
    const c = await prisma.contact.findFirst({ where: { id: input.contactId, userId }, select: { id: true } });
    if (!c) throw new OpError("Contact not found", 404);
  }
  const meeting = await prisma.meeting.create({
    data: { userId, contactId: input.contactId ?? null, title: v.title, startsAt: v.startsAt, endsAt: v.endsAt ?? null, notes: v.notes ?? null, source },
    select: meetingSelect,
  });

  let stoppedEnrollments = 0;
  const movedEntries: { id: string; from: PipelineStage; to: PipelineStage }[] = [];
  if (input.contactId) {
    const contactId = input.contactId;
    const active = await prisma.campaignEnrollment.findMany({ where: { userId, contactId, status: "ACTIVE" }, select: { id: true } });
    if (active.length) {
      const ids = active.map((e) => e.id);
      const r = await prisma.campaignEnrollment.updateMany({
        where: { id: { in: ids }, userId, status: "ACTIVE" },
        data: { status: "STOPPED", stopReason: "meeting_booked", nextDueAt: null },
      });
      stoppedEnrollments = r.count;
      // Emails still waiting for those sequences must not go out now.
      await prisma.outboundEmail.updateMany({
        where: { userId, enrollmentId: { in: ids }, status: { in: ["PENDING_APPROVAL", "APPROVED", "HELD"] } },
        data: { status: "CANCELLED", error: "Meeting booked" },
      });
    }
    const entries = await prisma.pipelineEntry.findMany({ where: { userId, contactId }, select: { id: true, pipelineId: true, stage: true } });
    for (const e of entries) {
      const next = stageAfterMeeting(e.stage);
      if (!next) continue;
      // Conditional on the stage we read, so a concurrent move is never undone.
      const r = await prisma.pipelineEntry.updateMany({ where: { id: e.id, userId, stage: e.stage }, data: { stage: next, lastActivityAt: new Date() } });
      if (r.count === 0) continue;
      movedEntries.push({ id: e.id, from: e.stage, to: next });
      await emitStageChanged(userId, { id: e.id, pipelineId: e.pipelineId, contactId, stage: next, previousStage: e.stage });
    }
  }
  await emitEvent(userId, "meeting.booked", {
    meetingId: meeting.id,
    contactId: meeting.contactId,
    title: meeting.title,
    startsAt: meeting.startsAt.toISOString(),
    endsAt: meeting.endsAt?.toISOString() ?? null,
    source,
  });
  return { meeting, stoppedEnrollments, movedEntries };
}

async function ownedMeeting(userId: string, id: string) {
  const m = await prisma.meeting.findUnique({ where: { id } });
  if (!m || m.userId !== userId) throw new OpError("Meeting not found", 404);
  return m;
}

export async function updateMeeting(
  userId: string,
  id: string,
  input: { title?: string; startsAt?: string | Date; endsAt?: string | Date | null; notes?: string | null },
) {
  const m = await ownedMeeting(userId, id);
  const v = cleanMeeting(input);
  const startsAt = v.startsAt ?? m.startsAt;
  const endsAt = v.endsAt !== undefined ? v.endsAt : m.endsAt;
  if (endsAt && endsAt <= startsAt) throw new OpError("A meeting must end after it starts.", 400);
  return prisma.meeting.update({ where: { id }, data: v, select: meetingSelect });
}

export async function deleteMeeting(userId: string, id: string) {
  await ownedMeeting(userId, id);
  await prisma.meeting.delete({ where: { id } });
  return { id, deleted: true };
}
