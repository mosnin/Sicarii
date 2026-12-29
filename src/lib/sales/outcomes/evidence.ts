import { Prisma } from "@/generated/prisma/client";
import { type Query, maxSends } from "./contract";

export interface Evidence {
  week: string | null;
  accepted: number;
  excluded: number;
  repeats: number;
  sameCompany: number;
  observed: number;
  mature: number;
  incomplete: number;
  broken: number;
  ambiguous: number;
  uncertain: number;
  unlinked: number;
  threadOnly: number;
  automated: number;
  bounces: number;
  delayed: number;
  replies: number;
  interested: number;
  optOut: number;
  wins: number;
  unknown: number;
  underDay: number;
  underWeek: number;
}

// The supported transport writes a single angle-bracketed Message-ID.
// Keep comparisons exact even for IDs that differ only by case. A bare
// provider ID or message chain is never used for attribution.
const rfc =
  "^<[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+([.][A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?([.][a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)*>$";
export const humanIntents = [
  "accepted_offer",
  "interested",
  "objection",
  "not_interested",
  "wrong_person",
  "question",
  "unsubscribe",
  "escalate",
];

// All quantities count sends, including diagnostics such as bounces.
// Direct replies are evidence, never a provider guarantee of delivery.
// Read the campaign once. Only grouped integers leave the database.
export function evidenceQuery(userId: string, q: Query, now: Date) {
  const until = new Date(Math.min(+now, +q.stop));
  const filter = q.mailboxId ? Prisma.sql`AND o."mailboxId"=${q.mailboxId}` : Prisma.empty;
  const byCompany = q.unit === "company";
  const unitRank = byCompany
    ? Prisma.sql`row_number() over(partition by company order by sent,id)`
    : Prisma.sql`1`;
  const winner =
    q.endpoint === "optOut"
      ? Prisma.sql`opt_out`
      : q.endpoint === "interested"
        ? Prisma.sql`interested`
        : Prisma.sql`replied`;
  const selection = Prisma.sql`
    WITH bounded AS MATERIALIZED (
      SELECT o.id, o."contactId" AS person, o."sentAt" AS sent,
        o."mailboxId" AS box,o."threadId" AS thread,o."providerMessageId" AS key,
        o."enrollmentId" AS enrollment, lower(btrim(o."toAddr")) AS addr
      FROM outbound_emails o
      WHERE o."userId"=${userId} AND o."campaignId"=${q.campaignId} AND o.kind='COLD'
        AND o.step=0 AND o.status='SENT' AND o."sentAt">=${q.start} AND o."sentAt"<${until}
        ${filter}
      LIMIT ${maxSends + 1}
    ), guarded AS MATERIALIZED (
      SELECT s.*, coalesce('e:'||e.id,'d:'||split_part(addr,'@',2)) AS company,
        CASE WHEN c.id IS NULL OR ce.id IS NULL OR length(addr)>320 OR strpos(addr,'@')<2 OR right(addr,1)='@'
             OR addr LIKE '%@%@%' OR translate(addr, ' <>,\t\r\n','')<>addr
             OR EXISTS (SELECT 1 FROM scalar_outreach_mailboxes b
               WHERE b."userId"=${userId} AND lower(btrim(b.email))=s.addr)
          THEN 'excluded'
          WHEN EXISTS (SELECT 1 FROM outbound_emails p
            WHERE p."userId"=${userId} AND p."campaignId"=${q.campaignId}
              AND p."contactId"=s.person AND p.status='SENT' AND p.kind='COLD' AND p.step=0
              AND (p."sentAt",p.id)<(s.sent,s.id))
          THEN 'repeat' ELSE 'eligible' END AS reason
      FROM bounded s
      LEFT JOIN contacts c ON c.id=s.person AND c."userId"=${userId}
      LEFT JOIN entities e ON e.id=c."entityId" AND e."userId"=${userId}
      LEFT JOIN campaign_enrollments ce ON ce.id=s.enrollment AND ce."userId"=${userId}
        AND ce."campaignId"=${q.campaignId} AND ce."contactId"=c.id
      WHERE (SELECT count(*) FROM bounded)<=${maxSends}
    ), unique_addresses AS (
      SELECT g.id,g.box,g.person,g.addr,g.key,g.thread,g.sent,g.company,row_number() over(partition by addr order by sent,id) AS recipient_rank
      FROM guarded g WHERE reason NOT IN ('excluded','repeat')
    ), ranked AS (
      SELECT a.id,a.box,a.person,a.addr,a.key,a.thread,a.sent,${unitRank} AS unit_rank,
             sent+${q.horizonDays}::int*interval '1 day' AS deadline
      FROM unique_addresses a WHERE recipient_rank<2
    )`;
  const exclusions = Prisma.sql`
      (SELECT count(*)::int FROM guarded WHERE reason='excluded') AS excluded,
      ((SELECT count(*)::int FROM guarded WHERE reason='repeat')
        +(SELECT count(*)::int FROM unique_addresses WHERE recipient_rank>1)) AS repeats,
      (SELECT count(*)::int FROM ranked WHERE unit_rank>1) AS "sameCompany"`;
  return measure(userId, now, selection, exclusions, winner);
}

// A workspace delivery report counts each accepted message, including
// follow-ups and replies. Only campaign outcomes de-duplicate recipients
// and support projections. Both require identical direct reply evidence.
// Keep identity checks in a materialized classification step. Applying
// several text predicates as independent filters can collapse the planner
// estimate to a single send and rescan all replies once per message.
export function workspaceEvidenceQuery(
  userId: string,
  start: Date,
  stop: Date,
  horizonDays: number,
  now: Date,
) {
  const selection = Prisma.sql`
    WITH bounded AS MATERIALIZED (
      SELECT o.id, o."contactId" AS person, o."sentAt" AS sent,
        o."mailboxId" AS box,o."threadId" AS thread,o."providerMessageId" AS key,
        lower(btrim(o."toAddr")) AS addr
      FROM outbound_emails o
      WHERE o."userId"=${userId} AND o.status='SENT' AND o."sentAt">=${start} AND o."sentAt"<${stop}
      LIMIT ${maxSends + 1}
    ), ranked AS MATERIALIZED (
      SELECT s.*, CASE WHEN c.id IS NOT NULL
        AND length(addr)<=320 AND strpos(addr,'@')>1 AND right(addr,1)<>'@'
        AND addr NOT LIKE '%@%@%' AND translate(addr, ' <>,\t\r\n','')=addr
        AND NOT EXISTS (SELECT 1 FROM scalar_outreach_mailboxes b
          WHERE b."userId"=${userId} AND lower(btrim(b.email))=s.addr)
        THEN 1 ELSE 2 END AS unit_rank,
        s.sent+${horizonDays}::int*interval '1 day' AS deadline
      FROM bounded s LEFT JOIN contacts c ON c.id=s.person AND c."userId"=${userId}
      WHERE (SELECT count(*) FROM bounded)<=${maxSends}
    )`;
  const exclusions = Prisma.sql`
      (SELECT count(*)::int FROM ranked WHERE unit_rank>1) AS excluded,
      0 AS repeats,0 AS "sameCompany"`;
  return measure(userId, now, selection, exclusions, Prisma.sql`replied`);
}

function measure(
  userId: string,
  now: Date,
  selection: Prisma.Sql,
  exclusions: Prisma.Sql,
  winner: Prisma.Sql,
) {
  return Prisma.sql`${selection}, subjects AS MATERIALIZED (
      SELECT s.*,
        (mb.id IS NOT NULL AND length(key)<=998 AND key ~ ${rfc} AND key NOT LIKE '%..%') IS TRUE AS well_formed,
        mb.provider::text AS provider,
        EXISTS (SELECT 1 FROM outbound_emails o WHERE o."userId"=${userId}
            AND o."mailboxId"=mb.id AND o."providerMessageId"=s.key AND o.id<>s.id) AS ambiguous,
        EXISTS (SELECT 1 FROM scalar_inbox_windows w WHERE w."mailboxId"=mb.id
            AND w.since<=s.sent AND w.through>=s.deadline) AS covered
      FROM ranked s LEFT JOIN scalar_outreach_mailboxes mb ON mb.id=s.box AND mb."userId"=${userId}
      WHERE unit_rank<2
    ), messages AS (
      SELECT s.id,m."receivedAt" AS received, m.intent,m."optOutRule" IS NOT NULL AS unsubscribed,
        (lower(btrim(m."fromAddr"))=s.addr AND (m."contactId" IS NULL OR m."contactId"=s.person)
         AND m."handledAt"<=${now} AND m."senderDomainVerified" IS NOT FALSE
         AND (s.provider<>'AGENTMAIL' OR m."senderDomainVerified" IS TRUE)
         AND m.intent IN (${Prisma.join(humanIntents)})) IS TRUE AS classified,
        m."receivedAt"<s.deadline AS on_time, false AS unlinked, false AS thread_only
      FROM subjects s JOIN scalar_outreach_messages m ON m."mailboxId"=s.box AND m."inReplyTo"=s.key
      WHERE s.well_formed AND NOT s.ambiguous AND s.deadline<=${now}
        AND m."userId"=${userId} AND m.direction='INBOUND' AND m."createdAt"<=${now}
        AND m."receivedAt">=s.sent AND m."receivedAt"<${now}
        AND m."receivedAt"<s.deadline+interval '30 days'
      UNION ALL
      SELECT s.id,NULL,NULL,false,false,NULL,true,s.thread<>'' AND m."threadId"=s.thread
      FROM subjects s JOIN scalar_outreach_messages m ON m."mailboxId"=s.box AND m."fromAddr"=s.addr
      WHERE s.provider IS NOT NULL AND s.deadline<=${now}
        AND m."userId"=${userId} AND m.direction='INBOUND' AND m."createdAt"<=${now}
        AND m."receivedAt">=s.sent AND m."receivedAt"<s.deadline
        AND coalesce(m.intent,'') NOT IN ('bounce','auto_reply','ooo','form_lead')
        AND (m."inReplyTo" IS NULL OR length(m."inReplyTo")>998 OR m."inReplyTo" !~ ${rfc} OR m."inReplyTo" LIKE '%..%')
    ), grouped AS (
      SELECT id,
        bool_or(unlinked) AS unlinked, bool_or(thread_only) AS thread_only,
        bool_or(on_time AND classified) AS replied,
        bool_or(on_time AND classified AND intent IN ('interested','accepted_offer') AND NOT unsubscribed) AS interested,
        bool_or(on_time AND classified AND (intent='unsubscribe' OR unsubscribed)) AS opt_out,
        bool_or(on_time AND intent='bounce') AS bounced,
        bool_or(on_time AND intent IN ('auto_reply','ooo','form_lead')) AS automated,
        bool_or(on_time AND NOT classified AND coalesce(intent,'') NOT IN ('bounce','auto_reply','ooo','form_lead')) AS uncertain,
        bool_or(NOT on_time AND classified) AS delayed,
        min(received) FILTER(WHERE on_time AND classified) AS first_reply
      FROM messages GROUP BY id
    ), outcomes AS (
      SELECT s.*,s.deadline<=${now} AS mature, d.*,
        ${winner} IS TRUE AS won,
        (NOT s.covered OR NOT s.well_formed OR s.ambiguous OR d.uncertain IS TRUE OR d.unlinked IS TRUE) AS missing,
        to_char(date_trunc('week',s.sent),'YYYY-MM-DD') AS week
      FROM subjects s LEFT JOIN grouped d ON d.id=s.id
    )
    SELECT week,
      (SELECT count(*)::int FROM bounded) AS accepted,
      ${exclusions},
      count(*)::int AS observed,
      count(*) FILTER(WHERE mature)::int AS mature,
      count(*) FILTER(WHERE mature AND NOT covered)::int AS incomplete,
      count(*) FILTER(WHERE mature AND NOT well_formed)::int AS broken,
      count(*) FILTER(WHERE mature AND well_formed AND ambiguous)::int AS ambiguous,
      count(*) FILTER(WHERE mature AND uncertain)::int AS uncertain,
      count(*) FILTER(WHERE mature AND unlinked)::int AS unlinked,
      count(*) FILTER(WHERE mature AND thread_only)::int AS "threadOnly",
      count(*) FILTER(WHERE mature AND automated)::int AS automated,
      count(*) FILTER(WHERE mature AND bounced)::int AS bounces,
      count(*) FILTER(WHERE mature AND delayed AND replied IS NOT TRUE)::int AS delayed,
      count(*) FILTER(WHERE mature AND replied)::int AS replies,
      count(*) FILTER(WHERE mature AND interested)::int AS interested,
      count(*) FILTER(WHERE mature AND opt_out)::int AS "optOut",
      count(*) FILTER(WHERE mature AND won)::int AS wins,
      count(*) FILTER(WHERE mature AND NOT won AND missing)::int AS unknown,
      count(*) FILTER(WHERE mature AND first_reply<sent+interval '1 day')::int AS "underDay",
      count(*) FILTER(WHERE mature AND first_reply<sent+interval '7 days')::int AS "underWeek"
    FROM outcomes GROUP BY GROUPING SETS ((), (week)) ORDER BY week NULLS FIRST`;
}
