/**
 * BI panels against the database: load the tenant's rows a definition needs,
 * answer it, and keep the panels a workspace has saved. Every read is scoped
 * to the tenant, and a definition is normalized on the way in and on every
 * read, so a stored panel can only ever ask what the vocabulary allows.
 */

import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { OpError } from "@/lib/op-error";

import { resolveDeals, resolveSignals, windowStart, type PanelAnswer } from "./resolve";
import { describePanel, MAX_ROWS, normalizePanel, PRESET_NAMES, PRESETS, type PanelDefinition, type PresetName } from "./vocabulary";

async function getPrisma(): Promise<PrismaClient> {
  return (await import("@/lib/prisma")).prisma;
}

/** Most rows one panel reads. A workspace past this sees the newest, and the answer says it was cut. */

export interface AnsweredPanel {
  definition: PanelDefinition;
  /** What it asks, in one line, computed from the definition. */
  describes: string;
  answer: PanelAnswer;
}

export async function answerPanel(userId: string, input: unknown, opts: { db?: PrismaClient; now?: Date } = {}): Promise<AnsweredPanel> {
  const db = opts.db ?? (await getPrisma());
  const now = opts.now ?? new Date();
  const definition = normalizePanel(input);
  let answer: PanelAnswer;
  if (definition.source === "deals") {
    const rows = await db.pipelineEntry.findMany({
      where: { userId },
      orderBy: { updatedAt: "desc" },
      take: MAX_ROWS + 1,
      select: {
        id: true,
        stage: true,
        amount: true,
        currency: true,
        pipelineId: true,
        createdAt: true,
        closedAt: true,
        updatedAt: true,
        pipeline: { select: { name: true } },
      },
    });
    answer = resolveDeals(
      definition,
      rows.slice(0, MAX_ROWS).map(({ pipeline, ...d }) => ({ ...d, pipelineName: pipeline.name })),
      now,
    );
    if (rows.length > MAX_ROWS) answer.partial = true;
  } else {
    const since = windowStart(definition.filter.window, now);
    const where: Prisma.SignalWhereInput = { userId, NOT: { detector: "scalar", kind: "INTENT" }, ...(since ? { observedAt: { gte: since } } : {}) };
    const rows = await db.signal.findMany({
      where,
      orderBy: { observedAt: "desc" },
      take: MAX_ROWS + 1,
      select: { kind: true, detector: true, score: true, observedAt: true },
    });
    answer = resolveSignals(definition, rows.slice(0, MAX_ROWS), now);
    if (rows.length > MAX_ROWS) answer.partial = true;
  }
  return { definition, describes: describePanel(definition), answer };
}

/** A preset by name, or a definition as written; pipeline by stage when neither is given. */
export function definitionFrom(input: { preset?: string; definition?: unknown }): unknown {
  if (input.preset !== undefined) {
    if (!(PRESET_NAMES as string[]).includes(input.preset)) throw new OpError(`preset must be one of ${PRESET_NAMES.join(", ")}`, 400);
    return PRESETS[input.preset as PresetName].definition;
  }
  return input.definition ?? PRESETS.pipeline_by_stage.definition;
}

export interface SavedPanel {
  id: string;
  title: string;
  definition: PanelDefinition;
  authorLabel: string | null;
  createdAt: string;
}

type PanelRow = { id: string; title: string; definition: Prisma.JsonValue; authorLabel: string | null; createdAt: Date };
const saved = (p: PanelRow): SavedPanel => ({
  id: p.id,
  title: p.title,
  definition: normalizePanel(p.definition),
  authorLabel: p.authorLabel,
  createdAt: p.createdAt.toISOString(),
});
const SELECT = { id: true, title: true, definition: true, authorLabel: true, createdAt: true } as const;

export async function savePanel(
  userId: string,
  input: { title: string; definition: unknown; author?: { id: string; label: string } | null },
  db?: PrismaClient,
): Promise<SavedPanel> {
  const client = db ?? (await getPrisma());
  const title = input.title.trim().slice(0, 120);
  if (!title) throw new OpError("A panel needs a title.", 400);
  const count = await client.panel.count({ where: { userId } });
  if (count >= 50) throw new OpError("This workspace has 50 panels. Delete one before saving another.", 400);
  const row = await client.panel.create({
    data: {
      userId,
      title,
      definition: normalizePanel(input.definition) as unknown as Prisma.InputJsonValue,
      authorId: input.author?.id ?? null,
      authorLabel: input.author?.label ?? null,
    },
    select: SELECT,
  });
  return saved(row);
}

export async function getPanel(userId: string, id: string, db?: PrismaClient): Promise<SavedPanel & { describes: string; answer: PanelAnswer }> {
  const client = db ?? (await getPrisma());
  const row = await client.panel.findFirst({ where: { id, userId }, select: SELECT });
  if (!row) throw new OpError("Panel not found", 404);
  const p = saved(row);
  const answered = await answerPanel(userId, p.definition, { db: client });
  return { ...p, describes: answered.describes, answer: answered.answer };
}

export async function listPanels(userId: string, db?: PrismaClient): Promise<{ panels: SavedPanel[] }> {
  const client = db ?? (await getPrisma());
  const rows = await client.panel.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, take: 50, select: SELECT });
  return { panels: rows.map(saved) };
}

export async function deletePanel(userId: string, id: string, db?: PrismaClient): Promise<{ ok: true; id: string }> {
  const client = db ?? (await getPrisma());
  const row = await client.panel.findFirst({ where: { id, userId }, select: { id: true } });
  if (!row) throw new OpError("Panel not found", 404);
  await client.panel.delete({ where: { id } });
  return { ok: true, id };
}

export interface InsightRow {
  id: string | null;
  title: string;
  describes: string;
  definition: PanelDefinition;
  answer: PanelAnswer;
  authorLabel: string | null;
}

/** What the Insights page draws: the four built-in panels, then the workspace's saved ones, all answered. */
export async function insightsFor(userId: string, opts: { db?: PrismaClient; now?: Date } = {}): Promise<{ builtIn: InsightRow[]; saved: InsightRow[] }> {
  const db = opts.db ?? (await getPrisma());
  const builtIn = await Promise.all(
    PRESET_NAMES.map(async (name) => {
      const a = await answerPanel(userId, PRESETS[name].definition, { db, now: opts.now });
      return { id: null, title: PRESETS[name].title, describes: a.describes, definition: a.definition, answer: a.answer, authorLabel: null };
    }),
  );
  const { panels } = await listPanels(userId, db);
  const saved = await Promise.all(
    panels.map(async (p) => {
      const a = await answerPanel(userId, p.definition, { db, now: opts.now });
      return { id: p.id, title: p.title, describes: a.describes, definition: a.definition, answer: a.answer, authorLabel: p.authorLabel };
    }),
  );
  return { builtIn, saved };
}
