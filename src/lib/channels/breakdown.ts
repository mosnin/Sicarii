import { Prisma } from "@/generated/prisma/client";

export type CampaignRow = {
  id: string;
  name: string;
  status: string;
  enrolled: number;
  emailed: number;
  replied: number;
  meetings: number;
};
export type InboxRow = {
  id: string;
  email: string;
  status: string;
  emailed: number;
  replied: number;
  bounced: number;
};

type Scope = {
  userId: string;
  from: Date;
  to: Date;
  campaignId: string | null;
  mailboxId: string | null;
  outbound: Prisma.Sql;
  inbound: Prisma.Sql;
  enrolled: Prisma.Sql;
};

// Aggregate once for the visible keys. Each campaign credits a responding
// member at most once. Membership can overlap and implies no attribution.
export function campaigns({ userId, from, to, campaignId, outbound, inbound }: Scope) {
  return Prisma.sql`
    WITH selected AS MATERIALIZED (
      SELECT id,name,status::text,"createdAt" FROM campaigns
      WHERE "userId"=${userId} ${campaignId ? Prisma.sql`AND id=${campaignId}` : Prisma.empty}
      ORDER BY "createdAt" DESC,id LIMIT 101
    ), people AS MATERIALIZED (
      SELECT e."campaignId", e."contactId", e."createdAt", e."updatedAt", e."stopReason"
      FROM campaign_enrollments e
      JOIN selected s ON s.id=e."campaignId"
      JOIN contacts c ON c.id=e."contactId" AND c."userId"=${userId}
      WHERE e."userId"=${userId}
    ), replies AS (
      SELECT DISTINCT m."contactId" FROM scalar_outreach_messages m WHERE ${inbound}
    ), rollup AS (
      SELECT p."campaignId",
        count(*) FILTER(WHERE p."createdAt">=${from} AND p."createdAt"<${to})::int AS enrolled,
        count(r."contactId")::int AS replied,
        count(*) FILTER(WHERE p."stopReason"='meeting_booked'
          AND p."updatedAt">=${from} AND p."updatedAt"<${to})::int AS meetings
      FROM people p LEFT JOIN replies r USING("contactId")
      GROUP BY p."campaignId"
    ), sends AS (
      SELECT o."campaignId",count(*)::int AS emailed FROM outbound_emails o
      JOIN selected s ON s.id=o."campaignId"
      WHERE o."userId"=${userId} AND o.status='SENT' AND o."sentAt">=${from} AND o."sentAt"<${to} ${outbound}
      GROUP BY o."campaignId"
    )
    SELECT s.id,s.name,s.status, coalesce(n.enrolled,0) AS enrolled,coalesce(t.emailed,0) AS emailed,
      coalesce(n.replied,0) AS replied,coalesce(n.meetings,0) AS meetings
    FROM selected s LEFT JOIN rollup n ON n."campaignId"=s.id LEFT JOIN sends t ON t."campaignId"=s.id
    ORDER BY s."createdAt" DESC,s.id`;
}

// Inbox activity counts messages. A bounce can arrive without a contact.
export function mailboxes({ userId, from, to, mailboxId, outbound, inbound, enrolled }: Scope) {
  return Prisma.sql`
    WITH selected AS MATERIALIZED (
      SELECT id,email,status::text,"createdAt" FROM scalar_outreach_mailboxes
      WHERE "userId"=${userId} ${mailboxId ? Prisma.sql`AND id=${mailboxId}` : Prisma.empty}
      ORDER BY "createdAt",id LIMIT 101
    ), messages AS (
      SELECT m."mailboxId",
        count(*) FILTER(WHERE ${inbound})::int AS replied,
        count(*) FILTER(WHERE m.intent='bounce')::int AS bounced
      FROM scalar_outreach_messages m JOIN selected s ON s.id=m."mailboxId"
      WHERE m."userId"=${userId} AND m.direction='INBOUND'
        AND m."receivedAt">=${from} AND m."receivedAt"<${to} ${enrolled}
      GROUP BY m."mailboxId"
    ), sends AS (
      SELECT o."mailboxId",count(*)::int AS emailed FROM outbound_emails o JOIN selected s ON s.id=o."mailboxId"
      WHERE o."userId"=${userId} AND o.status='SENT' AND o."sentAt">=${from} AND o."sentAt"<${to} ${outbound}
      GROUP BY o."mailboxId"
    )
    SELECT s.id,s.email,s.status,coalesce(t.emailed,0) AS emailed,coalesce(m.replied,0) AS replied,
      coalesce(m.bounced,0) AS bounced
    FROM selected s LEFT JOIN messages m ON m."mailboxId"=s.id LEFT JOIN sends t ON t."mailboxId"=s.id
    ORDER BY s."createdAt",s.id`;
}
