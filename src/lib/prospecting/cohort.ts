// Cohort builder: companies by the signals they carry now. Uses the newest
// observation per entity + code (per role for HIRING_ROLE). Filters:
//   must     codes the company must carry (newest observation present)
//   exclude  codes it must not carry
//   ranges   "CODE:min:max" on the newest num (either bound may be empty)
// Paged, exportable to CSV, and savable as a Segment of the cohort's contacts.

import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { OpError } from "@/lib/op-error";
import { toCsv } from "@/lib/csv";
import { createSegment } from "@/lib/field-operations";
import { SIGNAL_CODES } from "@/lib/prospecting/signals";

export interface NumRange {
  code: string;
  min: number | null;
  max: number | null;
}

export interface CohortQuery {
  must: string[];
  exclude: string[];
  ranges: NumRange[];
  minFit?: number | null;
  page: number;
  pageSize: number;
}

const CODE_RE = /^[A-Z][A-Z0-9_]{1,40}$/;

function checkCode(code: string): string {
  const c = code.trim().toUpperCase();
  if (!CODE_RE.test(c) || !SIGNAL_CODES.has(c)) throw new OpError(`Unknown signal code: ${code}`, 400);
  return c;
}

/** Parse "SERP_RANK:11:30", "OPEN_ROLES:3:" or "BLOG_STALE::24". */
export function parseRange(spec: string): NumRange {
  const [rawCode, rawMin = "", rawMax = ""] = spec.split(":");
  const code = checkCode(rawCode ?? "");
  const num = (s: string) => {
    if (s.trim() === "") return null;
    const n = Number(s);
    if (!Number.isFinite(n)) throw new OpError(`Bad range bound in "${spec}"`, 400);
    return n;
  };
  const min = num(rawMin);
  const max = num(rawMax);
  if (min == null && max == null) throw new OpError(`Range "${spec}" needs a min or a max`, 400);
  if (min != null && max != null && min > max) throw new OpError(`Range "${spec}" has min above max`, 400);
  return { code, min, max };
}

function list(v: string | string[] | null | undefined): string[] {
  if (!v) return [];
  return (Array.isArray(v) ? v : [v]).flatMap((s) => s.split(",")).map((s) => s.trim()).filter(Boolean);
}

/** Build a CohortQuery from loose inputs (query string or tool args). */
export function toCohortQuery(input: { must?: string | string[] | null; exclude?: string | string[] | null; range?: string | string[] | null; minFit?: number | string | null; page?: number | string | null; pageSize?: number | string | null }): CohortQuery {
  const must = list(input.must).map(checkCode);
  const exclude = list(input.exclude).map(checkCode);
  const ranges = list(input.range).map(parseRange);
  const clash = must.filter((c) => exclude.includes(c));
  if (clash.length) throw new OpError(`A code can't be both required and excluded: ${clash.join(", ")}`, 400);
  const page = Math.max(1, Math.trunc(Number(input.page ?? 1)) || 1);
  const pageSize = Math.min(Math.max(Math.trunc(Number(input.pageSize ?? 50)) || 50, 1), 500);
  const minFit = input.minFit == null || input.minFit === "" ? null : Number(input.minFit);
  return { must: [...new Set(must)], exclude: [...new Set(exclude)], ranges, minFit: Number.isFinite(minFit) ? minFit : null, page, pageSize };
}

function whereSql(userId: string, q: CohortQuery): Prisma.Sql {
  const parts: Prisma.Sql[] = [Prisma.sql`e."userId" = ${userId}`, Prisma.sql`e.status <> 'ARCHIVED'`];
  for (const code of q.must) {
    parts.push(Prisma.sql`EXISTS (SELECT 1 FROM latest l WHERE l."entityId" = e.id AND l.code = ${code} AND (l.num IS NULL OR l.num > 0))`);
  }
  for (const code of q.exclude) {
    parts.push(Prisma.sql`NOT EXISTS (SELECT 1 FROM latest l WHERE l."entityId" = e.id AND l.code = ${code} AND (l.num IS NULL OR l.num > 0))`);
  }
  for (const r of q.ranges) {
    const bounds: Prisma.Sql[] = [Prisma.sql`l.num IS NOT NULL`];
    if (r.min != null) bounds.push(Prisma.sql`l.num >= ${r.min}`);
    if (r.max != null) bounds.push(Prisma.sql`l.num <= ${r.max}`);
    parts.push(Prisma.sql`EXISTS (SELECT 1 FROM latest l WHERE l."entityId" = e.id AND l.code = ${r.code} AND ${Prisma.join(bounds, " AND ")})`);
  }
  if (q.minFit != null) parts.push(Prisma.sql`e."fitScore" >= ${q.minFit}`);
  return Prisma.join(parts, " AND ");
}

function latestCte(userId: string): Prisma.Sql {
  return Prisma.sql`
    WITH latest AS (
      SELECT DISTINCT ON ("entityId", code, CASE WHEN code = 'HIRING_ROLE' THEN lower(coalesce(text, '')) ELSE '' END)
        "entityId", code, num, text
      FROM entity_signals
      WHERE "userId" = ${userId}
      ORDER BY "entityId", code, CASE WHEN code = 'HIRING_ROLE' THEN lower(coalesce(text, '')) ELSE '' END, "observedAt" DESC
    )`;
}

export interface CohortRow {
  id: string;
  name: string;
  domain: string | null;
  website: string | null;
  industry: string | null;
  location: string | null;
  fitScore: number | null;
  contacts: number;
  signals: string[];
}

export async function buildCohort(userId: string, q: CohortQuery) {
  const where = whereSql(userId, q);
  const offset = (q.page - 1) * q.pageSize;
  const [rows, total] = await Promise.all([
    prisma.$queryRaw<CohortRow[]>(Prisma.sql`
      ${latestCte(userId)}
      SELECT e.id, e.name, e.domain, e.website, e.industry, e.location, e."fitScore",
        (SELECT COUNT(*)::int FROM contacts c WHERE c."entityId" = e.id AND c."userId" = ${userId}) AS contacts,
        COALESCE((SELECT array_agg(DISTINCT l.code) FROM latest l WHERE l."entityId" = e.id AND (l.num IS NULL OR l.num > 0)), ARRAY[]::text[]) AS signals
      FROM entities e
      WHERE ${where}
      ORDER BY e."fitScore" DESC NULLS LAST, e."updatedAt" DESC, e.id
      LIMIT ${q.pageSize} OFFSET ${offset}
    `),
    prisma.$queryRaw<{ n: bigint }[]>(Prisma.sql`
      ${latestCte(userId)}
      SELECT COUNT(*) AS n FROM entities e WHERE ${where}
    `),
  ]);
  const count = Number(total[0]?.n ?? 0);
  return { total: count, page: q.page, pageSize: q.pageSize, pages: Math.ceil(count / q.pageSize), rows };
}

export const COHORT_CSV_COLUMNS = ["name", "domain", "website", "industry", "location", "fitScore", "contacts", "signals"];

/** Every matching company (max 5000) as CSV. */
export async function cohortCsv(userId: string, q: CohortQuery): Promise<string> {
  const all: CohortRow[] = [];
  for (let page = 1; page <= 10; page++) {
    const res = await buildCohort(userId, { ...q, page, pageSize: 500 });
    all.push(...res.rows);
    if (page >= res.pages) break;
  }
  return toCsv(all.map((r) => ({ ...r, signals: r.signals.join(";") })) as unknown as Record<string, unknown>[], COHORT_CSV_COLUMNS);
}

/** Save the cohort's contacts (max 5000 across up to 2000 companies) as a Segment. */
export async function saveCohortAsSegment(userId: string, q: CohortQuery, input: { name: string; goal?: string }) {
  const ids: string[] = [];
  for (let page = 1; page <= 4; page++) {
    const res = await buildCohort(userId, { ...q, page, pageSize: 500 });
    ids.push(...res.rows.map((r) => r.id));
    if (page >= res.pages) break;
  }
  if (ids.length === 0) throw new OpError("No companies match this cohort.", 404);
  const contacts = await prisma.contact.findMany({ where: { userId, entityId: { in: ids } }, select: { id: true }, take: 5000 });
  const segment = await createSegment(userId, {
    name: input.name,
    goal: input.goal ?? `Cohort: must ${q.must.join(",") || "-"}; exclude ${q.exclude.join(",") || "-"}; ranges ${q.ranges.map((r) => `${r.code}:${r.min ?? ""}:${r.max ?? ""}`).join(",") || "-"}`,
    contactIds: contacts.map((c) => c.id),
  });
  return { segment, companies: ids.length, contacts: contacts.length };
}
