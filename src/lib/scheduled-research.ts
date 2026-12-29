import type { ResearchSchedule } from "@/generated/prisma/client";
import { checkCreationBudget } from "@/lib/creation-guard";
import { withCredits } from "@/lib/credits";
import { exaIntentSearch, isExaConfigured, isMeaningful } from "@/lib/exa";
import { isLinkupConfigured, linkupDeepResearch, linkupSearch } from "@/lib/linkup";
import { prisma } from "@/lib/prisma";
import { claimSlot } from "@/lib/schedule-ticks";
import { backgroundWork } from "@/lib/wallet/context";

type Created = {
  id: string;
  kind: "entity" | "contact";
  name?: string | null;
  domain?: string | null;
  url?: string | null;
};
type Target = Pick<ResearchSchedule, "targetType" | "targetId" | "userId">;
type Result = { answer?: string; sources: { url: string; title?: string; snippet?: string }[] };

function sourceList(sources: Result["sources"]) {
  return sources.slice(0, 5).flatMap(({ url, title, snippet }) => {
    try {
      const parsed = new URL(url);
      if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) return [];
      const domain = parsed.hostname.replace(/^www\./, "");
      const name = isMeaningful(title) ? title : domain;
      if (!isMeaningful(name) || !domain) return [];
      return [{ name, domain, url: parsed.href, snippet }];
    } catch {
      return [];
    }
  });
}

async function available({ targetType, targetId, userId }: Target) {
  if (!targetType && !targetId) return true;
  if (!targetId) return false;
  const where = { userId, id: targetId, status: { not: "ARCHIVED" as const } };
  const select = { id: true };
  return Boolean(
    targetType === "contact"
      ? await prisma.contact.findFirst({ where, select })
      : targetType === "entity" && (await prisma.entity.findFirst({ where, select })),
  );
}

export async function storeScheduledResults(
  { targetType, targetId, userId }: Target,
  result: Result,
  now: Date,
): Promise<Created[]> {
  const sources = sourceList(result.sources);
  if (targetType || targetId) {
    if (!targetId || (targetType !== "contact" && targetType !== "entity")) return [];
    const summary = [
      result.answer?.trim(),
      ...sources.map((s) => [s.name, s.snippet, s.url].filter(Boolean).join("\n")),
    ]
      .filter(Boolean)
      .join("\n\n");
    if (!summary) return [];
    const note = `Research on ${now.toISOString().slice(0, 10)}\n${summary.slice(0, 16_000)}`;
    // Append in the row lock. Preserve authored notes and every lifecycle
    // state beyond NEW even when an agent records a win during research.
    const count =
      targetType === "contact"
        ? await prisma.$executeRaw`
        UPDATE contacts SET notes=concat_ws(E'\n\n',nullif(notes,''),${note}::text),
          status=CASE WHEN status='NEW' THEN 'ENRICHED' ELSE status END, "updatedAt"=now()
        WHERE id=${targetId} AND "userId"=${userId} AND status<>'ARCHIVED'`
        : await prisma.$executeRaw`
        UPDATE entities SET notes=concat_ws(E'\n\n',nullif(notes,''),${note}::text),
          status=CASE WHEN status='NEW' THEN 'ENRICHED' ELSE status END, "updatedAt"=now()
        WHERE id=${targetId} AND "userId"=${userId} AND status<>'ARCHIVED'`;
    return count === 1 ? [{ id: targetId, kind: targetType }] : [];
  }
  const created: Created[] = [];
  if (!sources.length) return created;
  const { recent, limit } = await checkCreationBudget(userId);
  if (recent >= limit) return created;
  // Two schedules can discover the same domain. Serialize only the short
  // dedupe and insert stage for this account, outside all paid operations.
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM users WHERE id=${userId} FOR UPDATE`;
    const used = await tx.entity.findMany({
      where: { userId, domain: { in: sources.map((s) => s.domain), mode: "insensitive" } },
      select: { domain: true },
    });
    const domains = new Set(used.map((e) => e.domain?.toLowerCase()));
    for (const s of sources) {
      if (created.length >= limit - recent) break;
      if (domains.has(s.domain)) continue;
      const entity = await tx.entity.create({
        data: {
          userId,
          name: s.name,
          domain: s.domain,
          website: s.url,
          description: s.snippet,
          source: "research-schedule",
          tags: ["research"],
        },
        select: { id: true, name: true, domain: true, website: true },
      });
      domains.add(s.domain);
      created.push({
        id: entity.id,
        kind: "entity",
        name: entity.name,
        domain: entity.domain,
        url: entity.website,
      });
    }
  });
  return created;
}

async function search(schedule: ResearchSchedule): Promise<Result> {
  if (schedule.provider === "linkup") {
    const result =
      schedule.depth === "deep"
        ? await linkupDeepResearch(schedule.query)
        : await linkupSearch(schedule.query);
    return { answer: result.answer, sources: result.sources };
  }
  const results = await exaIntentSearch(schedule.query, {
    numResults: 10,
    includeText: true,
    includeSummary: true,
  });
  return {
    sources: results.map((r) => ({
      url: r.url,
      title: r.title,
      snippet: r.summary ?? r.text?.slice(0, 300),
    })),
  };
}

export async function runScheduledResearch(schedule: ResearchSchedule, now: Date) {
  const slot = await claimSlot("research", schedule, now);
  if (!slot || !(await available(schedule))) return null;
  const configured =
    schedule.provider === "linkup" ? isLinkupConfigured() : schedule.provider === "exa" && isExaConfigured();
  if (!configured) return null;
  const created = await backgroundWork(
    "research",
    () =>
      withCredits(
        schedule.userId,
        "deep_research",
        async (pay) => {
          const results = await search(schedule);
          const rows = await storeScheduledResults(schedule, results, now);
          if (rows.length) await pay({ ref: schedule.id });
          return rows;
        },
        { requestKey: slot.key },
      ),
    schedule.userId,
  );
  await slot.completed();
  return created;
}
