// Campaigns: the ops layer (Card 0020, gap row 3). userId-first, ownership
// checked, OpError on refusal, same convention as crm-operations.ts. REST
// routes, MCP tools and the scheduler all call these.
//
// Agents may create campaigns (as DRAFT), enroll, unenroll and pause. Making a
// campaign ACTIVE (which starts drafting and, with autopilot, sending) is a
// human decision bound to the current campaign revision in the REST route.

import { z } from "zod";
import { cancellation, reversible } from "./suppression-operations";
import { prisma } from "@/lib/prisma";
import type { CampaignStatus } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";
import { OUTREACH_DEFAULTS } from "@/lib/outreach/settings";
import { campaignWrite, type Caller, type Tx } from "./campaign-access";
import { emailDomain, normalizeEmail } from "@/lib/outreach/suppression";

export const MAX_SEQUENCE_LENGTH = 6;
export const MAX_PER_COMPANY = 2;
export const MAX_ENROLL_PER_CALL = 500;

export const campaignInput = z.object({
  name: z.string().trim().min(1).max(200),
  brief: z.string().trim().max(10000).nullable().optional(),
  sequenceLength: z.number().int().min(1).max(MAX_SEQUENCE_LENGTH).optional(),
  followUpDays: z
    .array(z.number().int().min(1).max(60))
    .max(MAX_SEQUENCE_LENGTH - 1)
    .optional(),
  segmentId: z.string().max(100).nullable().optional(),
});
export type CampaignInput = z.infer<typeof campaignInput>;
export const campaignPatch = campaignInput.partial();
export type CampaignPatch = z.infer<typeof campaignPatch>;

async function assertCampaign(userId: string, id: string, tx: Tx = prisma) {
  const c = await tx.campaign.findFirst({ where: { id, userId } });
  if (!c) throw new OpError("Campaign not found", 404);
  return c;
}

async function assertSegment(userId: string, segmentId: string | null | undefined, tx: Tx) {
  if (!segmentId) return;
  const seg = await tx.segment.findFirst({ where: { id: segmentId, userId }, select: { id: true } });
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
      id: true,
      name: true,
      status: true,
      revision: true,
      segmentId: true,
      sequenceLength: true,
      followUpDays: true,
      createdAt: true,
      updatedAt: true,
      _count: { select: { enrollments: true } },
    },
  });
  return campaigns.map(({ _count, ...c }) => ({ ...c, enrolled: _count.enrollments }));
}

export async function getCampaign(userId: string, id: string) {
  const campaign = await assertCampaign(userId, id);
  const stats = await campaignStats(userId, id);
  return { ...campaign, stats };
}

export async function createCampaign(c: Caller, input: CampaignInput) {
  const data = campaignInput.parse(input);
  const { userId } = c;
  return campaignWrite(c, null, async (tx) => {
    await assertSegment(userId, data.segmentId, tx);
    const settings =
      (await tx.outreachSettings.findUnique({
        where: { userId },
        select: { sequenceLength: true, followUpDays: true },
      })) ?? OUTREACH_DEFAULTS;
    const sequenceLength = data.sequenceLength ?? settings.sequenceLength;
    const campaign = await tx.campaign.create({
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
    await tx.salesCampaignChange.create({
      data: {
        campaignId: campaign.id,
        actor: c.actor,
        revision: campaign.revision,
        status: campaign.status,
        fields: ["created"],
      },
    });
    return campaign;
  });
}
export const campaignEdit = campaignPatch
  .extend({
    status: z.enum(["DRAFT", "ACTIVE", "PAUSED", "ARCHIVED"]).optional(),
    expectedRevision: z.int().positive().max(2147483647).optional(),
  })
  .strict();

// Human edits and the agent's emergency pause use one ordered write. A
// stale view must not silently activate a different brief or undo a pause.
export async function changeCampaign(c: Caller, id: string, raw: unknown) {
  const parsed = campaignEdit.safeParse(raw);
  if (!parsed.success) throw new OpError("Check the campaign fields and revision.");
  const { status, expectedRevision, ...data } = parsed.data;
  const human = c.actor.startsWith("human:");
  if (!human && (status !== "PAUSED" || Object.keys(data).length))
    throw new OpError("Agents may pause a campaign. A member edits, activates or archives it.", 403);
  if (!status && !Object.keys(data).length) throw new OpError("Choose a campaign change.");
  if (human && expectedRevision === undefined) throw new OpError("Reload the campaign before editing.", 428);
  const { userId } = c;
  return campaignWrite(c, id, async (tx) => {
    const cur = await assertCampaign(userId, id, tx);
    if (expectedRevision !== undefined && expectedRevision !== cur.revision)
      throw new OpError("The campaign changed. Reload and review the latest version.", 409);
    if (cur.status === "ARCHIVED") throw new OpError("This campaign is archived.", 409);
    if (status === "PAUSED" && cur.status !== "ACTIVE" && cur.status !== "PAUSED")
      throw new OpError("Only an active campaign can be paused.", 409);
    if (data.segmentId !== undefined) await assertSegment(userId, data.segmentId, tx);
    const sequenceLength = data.sequenceLength ?? cur.sequenceLength;
    const followUpDays =
      data.followUpDays !== undefined || data.sequenceLength !== undefined
        ? normalizeFollowUpDays(data.followUpDays ?? cur.followUpDays, sequenceLength)
        : cur.followUpDays;
    const next = {
      name: data.name ?? cur.name,
      brief: data.brief === undefined ? cur.brief : data.brief,
      segmentId: data.segmentId === undefined ? cur.segmentId : data.segmentId,
      sequenceLength,
      followUpDays,
      status: status ?? cur.status,
    };
    const fields = (Object.keys(next) as (keyof typeof next)[]).filter(
      (key) => JSON.stringify(cur[key]) !== JSON.stringify(next[key]),
    );
    if (!fields.length) return cur;
    const updated = await tx.campaign.update({
      where: { id, userId, revision: cur.revision },
      data: { ...next, revision: { increment: 1 } },
    });
    const where = { userId, campaignId: id, ...reversible };
    let held = 0,
      cancelled = 0,
      stopped = 0;
    if (status === "ARCHIVED") {
      stopped = (
        await tx.campaignEnrollment.updateMany({
          where: { userId, campaignId: id, status: "ACTIVE" },
          data: { status: "STOPPED", stopReason: "manual", nextDueAt: null },
        })
      ).count;
      cancelled = (await tx.outboundEmail.updateMany({ where, data: cancellation("Campaign archived.") }))
        .count;
    } else if (fields.some((k) => k !== "name" && k !== "status")) {
      // No automatic reapproval of drafts written for an older brief.
      const message = "Campaign settings changed. Check this draft against the new brief and timing.";
      held = (
        await tx.outboundEmail.updateMany({
          where,
          data: {
            ...cancellation(message),
            status: "HELD",
            holdReasons: [{ code: "campaign_changed", message }],
          },
        })
      ).count;
    }
    await tx.salesCampaignChange.create({
      data: {
        campaignId: id,
        revision: updated.revision,
        actor: c.actor,
        previous: cur.status,
        status: updated.status,
        fields,
        stopped,
        cancelled,
        held,
      },
    });
    return updated;
  });
}

export function setCampaignStatus(c: Caller, id: string, status: CampaignStatus, expectedRevision?: number) {
  return changeCampaign(c, id, { status, expectedRevision });
}

export async function campaignHistory(userId: string, campaignId: string, actorId: string) {
  const rows = await prisma.salesCampaignChange.findMany({
    where: { campaignId, campaign: { is: { userId } } },
    orderBy: { revision: "desc" },
    take: 10,
    select: {
      actor: true,
      createdAt: true,
      revision: true,
      previous: true,
      status: true,
      fields: true,
      held: true,
      stopped: true,
      cancelled: true,
    },
  });
  return rows.map(({ actor, createdAt, ...rest }) => ({
    ...rest,
    at: createdAt.toISOString(),
    by: actor === "human:" + actorId ? "You" : actor.startsWith("human:") ? "Member" : "Agent",
  }));
}

/* ------------------------------ Enrollment ---------------------------- */

export interface EnrollCandidate {
  id: string;
  email: string | null;
  emailStatus: string | null;
  entityId: string | null;
}

export type EnrollSkipReason =
  | "not_found"
  | "no_email"
  | "invalid_email"
  | "suppressed"
  | "already_enrolled"
  | "company_cap";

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
    if (!c.email || !c.email.includes("@")) {
      skip("no_email");
      continue;
    }
    if ((c.emailStatus ?? "").toLowerCase() === "invalid" || !/^[^@\s]+@[^@\s]+$/.test(c.email.trim())) {
      skip("invalid_email");
      continue;
    }
    const email = normalizeEmail(c.email);
    const domain = emailDomain(email);
    if (ctx.suppressedEmails.has(email) || (domain && ctx.suppressedDomains.has(domain))) {
      skip("suppressed");
      continue;
    }
    if (ctx.alreadyEnrolled.has(c.id)) {
      skip("already_enrolled");
      continue;
    }
    const key = companyKey(c);
    if (key) {
      const n = counts.get(key) ?? 0;
      if (n >= cap) {
        skip("company_cap");
        continue;
      }
      counts.set(key, n + 1);
    }
    enroll.push(c);
  }
  return { enroll, skipped };
}

export async function enrollContacts(
  c: Caller,
  campaignId: string,
  input: { contactIds?: string[]; fromSegment?: boolean },
) {
  const { userId } = c;
  return campaignWrite(c, campaignId, async (tx) => {
    const campaign = await assertCampaign(userId, campaignId, tx);
    if (campaign.status === "ARCHIVED") throw new OpError("This campaign is archived.", 409);

    let ids = [...new Set(input.contactIds ?? [])];
    if (input.fromSegment) {
      if (!campaign.segmentId) throw new OpError("This campaign has no segment; pass contactIds.", 400);
      await assertSegment(userId, campaign.segmentId, tx);
      const members = await tx.contactSegment.findMany({
        where: { segmentId: campaign.segmentId, contact: { userId } },
        select: { contactId: true },
        orderBy: { contactId: "asc" },
        take: MAX_ENROLL_PER_CALL,
      });
      ids = [...new Set([...ids, ...members.map((m) => m.contactId)])];
    }
    if (ids.length === 0) throw new OpError("No contacts to enroll.", 400);
    if (ids.length > MAX_ENROLL_PER_CALL)
      throw new OpError(`At most ${MAX_ENROLL_PER_CALL} contacts per call.`, 400);

    const contacts = await tx.contact.findMany({
      where: { userId, id: { in: ids } },
      select: { id: true, email: true, emailStatus: true, entityId: true },
    });
    const found = new Set(contacts.map((c) => c.id));
    const notFound = ids
      .filter((id) => !found.has(id))
      .map((contactId) => ({ contactId, reason: "not_found" as const }));

    const emails = [
      ...new Set(
        contacts.map((c) => (c.email ? normalizeEmail(c.email) : null)).filter((e): e is string => !!e),
      ),
    ];
    const domains = [...new Set(emails.map(emailDomain).filter((d): d is string => !!d))];
    const companies = [...new Set(contacts.map(companyKey).filter((k): k is string => !!k))];
    const [suppressions, existing, active] = await Promise.all([
      emails.length
        ? tx.suppression.findMany({
            where: {
              userId,
              undoneAt: null,
              OR: [
                { kind: "EMAIL", value: { in: emails } },
                { kind: "DOMAIN", value: { in: domains } },
              ],
            },
            select: { kind: true, value: true },
          })
        : Promise.resolve([]),
      tx.campaignEnrollment.findMany({
        where: { userId, campaignId, contactId: { in: contacts.map((c) => c.id) } },
        select: { contactId: true },
      }),
      // Return one count per candidate company rather than pulling the
      // whole campaign's active audience into the application process.
      tx.$queryRaw<{ key: string; n: number }[]>`
      WITH counts AS (
        SELECT CASE WHEN nullif(c."entityId",'') IS NOT NULL THEN 'e:'||c."entityId"
          ELSE 'd:'||lower(btrim(reverse(split_part(reverse(c.email),'@',1)))) END AS key
        FROM campaign_enrollments e JOIN contacts c ON c.id=e."contactId" AND c."userId"=e."userId"
        WHERE e."userId"=${userId} AND e."campaignId"=${campaignId} AND e.status='ACTIVE'
      )
      SELECT key,count(*)::int AS n FROM counts WHERE key=ANY(${companies}::text[]) GROUP BY key`,
    ]);
    const activeByCompany = new Map(active.map(({ key, n }) => [key, n]));
    const ordered = new Map(contacts.map((person) => [person.id, person]));
    const { enroll, skipped } = filterEnrollment(
      ids.flatMap((id) => ordered.get(id) ?? []),
      {
        suppressedEmails: new Set(suppressions.filter((s) => s.kind === "EMAIL").map((s) => s.value)),
        suppressedDomains: new Set(suppressions.filter((s) => s.kind === "DOMAIN").map((s) => s.value)),
        alreadyEnrolled: new Set(existing.map((e) => e.contactId)),
        activeByCompany,
      },
    );

    let enrolled = 0;
    if (enroll.length) {
      const res = await tx.campaignEnrollment.createMany({
        data: enroll.map((c) => ({
          userId,
          campaignId,
          contactId: c.id,
          status: "ACTIVE" as const,
          nextStep: 0,
        })),
        skipDuplicates: true,
      });
      enrolled = res.count;
    }
    if (enrolled !== enroll.length)
      throw new OpError("Campaign membership changed. Reload the selection.", 409);
    return { enrolled, skipped: [...notFound, ...skipped] };
  });
}

/** Stop one person's sequence and cancel any of their drafts not yet sent. */
export async function unenrollContact(c: Caller, campaignId: string, contactId: string) {
  const { userId } = c;
  return campaignWrite(c, campaignId, async (tx) => {
    await assertCampaign(userId, campaignId, tx);
    const enrollment = await tx.campaignEnrollment.findFirst({ where: { userId, campaignId, contactId } });
    if (!enrollment) throw new OpError("That contact is not in this campaign.", 404);
    await tx.campaignEnrollment.update({
      where: { id: enrollment.id },
      data: { status: "STOPPED", stopReason: "manual", nextDueAt: null },
    });
    const cancelled = await tx.outboundEmail.updateMany({
      where: { userId, enrollmentId: enrollment.id, ...reversible },
      data: cancellation("Contact removed from this campaign."),
    });
    return { unenrolled: true, cancelledDrafts: cancelled.count };
  });
}

export async function listEnrollments(
  userId: string,
  campaignId: string,
  opts: { status?: "ACTIVE" | "COMPLETED" | "STOPPED"; limit?: number } = {},
) {
  await assertCampaign(userId, campaignId);
  return prisma.campaignEnrollment.findMany({
    where: { userId, campaignId, ...(opts.status ? { status: opts.status } : {}) },
    orderBy: { createdAt: "desc" },
    take: Math.min(Math.max(opts.limit ?? 100, 1), 500),
    select: {
      id: true,
      status: true,
      stopReason: true,
      nextStep: true,
      nextDueAt: true,
      whyPicked: true,
      writeAttempts: true,
      createdAt: true,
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
  const s = (rows: { status: string; count: number }[], k: string) =>
    rows.find((r) => r.status === k)?.count ?? 0;
  const stop = (...keys: string[]) =>
    byStop.filter((r) => r.stopReason && keys.includes(r.stopReason)).reduce((a, r) => a + r.count, 0);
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
    prisma.campaignEnrollment.groupBy({
      by: ["status"],
      where: { userId, campaignId },
      _count: { _all: true },
    }),
    prisma.campaignEnrollment.groupBy({
      by: ["stopReason"],
      where: { userId, campaignId, stopReason: { not: null } },
      _count: { _all: true },
    }),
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
export async function retryWrites(
  c: Caller,
  input: { reason: "no_tip" | "write_failed"; campaignId?: string },
) {
  const { userId } = c;
  if (input.campaignId !== undefined && !input.campaignId.trim())
    throw new OpError("Choose a valid campaign.");
  return campaignWrite(c, input.campaignId ?? null, async (tx) => {
    if (input.campaignId) {
      const current = await assertCampaign(userId, input.campaignId, tx);
      if (current.status === "ARCHIVED") throw new OpError("This campaign is archived.", 409);
    } else {
      await tx.$queryRaw`SELECT id FROM campaigns WHERE "userId"=${userId} AND status<>'ARCHIVED' ORDER BY id FOR UPDATE`;
    }
    // Retry has to meet the same rules as a new enrollment. Rank
    // candidates after excluding invalid and suppressed recipients, so
    // an ineligible record never consumes the last place at a company.
    // The campaign locks above serialize admission with other operators.
    const [result] = await tx.$queryRaw<{ requeued: number; skipped: number; remaining: number }[]>`
      WITH people AS (
        SELECT e.id,e.status,e."campaignId",e."updatedAt",
          lower(btrim(c.email)) AS email, lower(coalesce(c."emailStatus",'')) AS validity,
          lower(btrim(reverse(split_part(reverse(c.email),'@',1)))) AS domain,
          nullif(c."entityId",'') AS entity
        FROM campaign_enrollments e
        JOIN campaigns cp ON cp."userId"=e."userId" AND cp.id=e."campaignId"
        JOIN contacts c ON c.id=e."contactId" AND c."userId"=e."userId"
        WHERE e."userId"=${userId} AND cp.status<>'ARCHIVED'
          AND (${input.campaignId ?? null}::text IS NULL OR e."campaignId"=${input.campaignId ?? null})
          AND (e.status='ACTIVE' OR (e.status='STOPPED' AND e."stopReason"=${input.reason}))
      ), audience AS MATERIALIZED (
        SELECT *,coalesce('e:'||entity,'d:'||domain) AS company FROM people
      ), active AS (
        SELECT "campaignId",company,count(*) AS occupied FROM audience WHERE status='ACTIVE' GROUP BY 1,2
      ), eligible AS (
        SELECT a.id,a."updatedAt",coalesce(occupied,0) + row_number() OVER(
          PARTITION BY a."campaignId",a.company ORDER BY a."updatedAt",a.id
        ) AS slot
        FROM audience a LEFT JOIN active USING ("campaignId",company)
        WHERE status='STOPPED' AND a.validity<>'invalid' AND a.email ~ '^[^@[:space:]]+@[^@[:space:]]+$'
          AND NOT EXISTS (
            SELECT 1 FROM suppressions s WHERE s."userId"=${userId} AND s."undoneAt" IS NULL
            AND ((s.kind='EMAIL' AND s.value=a.email) OR (s.kind='DOMAIN' AND s.value=a.domain))
          )
      ), places AS (
        SELECT id,"updatedAt" FROM eligible WHERE slot<=${MAX_PER_COMPANY}
      ), selected AS (
        SELECT id FROM places ORDER BY "updatedAt",id LIMIT ${MAX_ENROLL_PER_CALL}
      ), changed AS (
        UPDATE campaign_enrollments e SET status='ACTIVE',"stopReason"=NULL,"writeAttempts"=0,
          "nextDueAt"=timezone('UTC',now()),"updatedAt"=timezone('UTC',now())
        FROM selected WHERE e.id=selected.id AND e."userId"=${userId}
          AND e.status='STOPPED' AND e."stopReason"=${input.reason}
        RETURNING e.id
      )
      SELECT (SELECT count(*) FROM changed)::int AS requeued,
        ((SELECT count(*) FROM audience WHERE status='STOPPED')-(SELECT count(*) FROM places))::int AS skipped,
        ((SELECT count(*) FROM places)-(SELECT count(*) FROM selected))::int AS remaining`;
    return result;
  });
}
