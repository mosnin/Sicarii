/**
 * BI panels: the closed vocabulary (normalization is total and never passes
 * an unknown value through), the four presets, the one resolver, and saved
 * panels scoped to their workspace.
 */
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import type { PrismaClient } from "@/generated/prisma/client";
import { closedAtFor } from "@/lib/field-operations";
import { answerPanel, definitionFrom, deletePanel, getPanel, listPanels, savePanel } from "@/lib/panels/operations";
import { closeDate, resolveDeals, resolveSignals, windowStart, type DealRow, type SignalRow } from "@/lib/panels/resolve";
import { limitNote } from "@/components/dashboard/insight-panel";
import { describePanel, LEGAL, MAX_LIMIT, MAX_ROWS, normalizePanel, PRESETS, PRESET_NAMES, vocabularyText } from "@/lib/panels/vocabulary";

import { FakeDb } from "./admetos-fakes";

const NOW = new Date("2026-12-13T12:00:00Z");
const at = (iso: string) => new Date(`${iso}T12:00:00Z`);

let n = 0;
function deal(p: Partial<DealRow> & { stage: string }): DealRow {
  n += 1;
  return {
    id: `d${n}`,
    amount: null,
    currency: null,
    pipelineId: "p1",
    pipelineName: "Q1 outbound",
    createdAt: at("2026-10-01"),
    closedAt: null,
    updatedAt: at("2026-10-01"),
    ...p,
  };
}

describe("the vocabulary", () => {
  it("normalizes anything, dropping unknown keys and values", () => {
    expect(normalizePanel(null)).toEqual(normalizePanel({}));
    const d = normalizePanel({ source: "deals", dimension: "signal_kind", measure: "avg_score", filter: { window: "forever", stage: "maybe", currency: "usd", sql: "drop" }, shape: "pie", limit: 9999, extra: 1 });
    expect(d).toEqual({ source: "deals", dimension: "none", measure: "count", filter: { window: "all", stage: "any", currency: "" }, shape: "metric", limit: MAX_LIMIT });
    expect(normalizePanel({ source: "signals", filter: { stage: "won", currency: "USD" } }).filter).toEqual({ window: "all", stage: "any", currency: "" });
    expect(normalizePanel({ limit: Number.NaN }).limit).toBe(12);
    expect(normalizePanel({ limit: -3 }).limit).toBe(1);
  });

  it("only offers what each source can answer, and the presets are already normal", () => {
    for (const name of PRESET_NAMES) expect(normalizePanel(PRESETS[name].definition)).toEqual(PRESETS[name].definition);
    for (const [source, legal] of Object.entries(LEGAL)) {
      for (const dimension of legal.dimensions) expect(normalizePanel({ source, dimension }).dimension).toBe(dimension);
      for (const measure of legal.measures) expect(normalizePanel({ source, measure }).measure).toBe(measure);
    }
    expect(vocabularyText()).toContain("signal_kind");
  });

  it("describes a definition from the definition", () => {
    expect(describePanel(normalizePanel(PRESETS.revenue_won_by_month.definition))).toBe("Value of won deals, by month closed, last 12 months");
    expect(describePanel(normalizePanel(PRESETS.signals_by_kind.definition))).toBe("Count of signals, by kind, last 30 days");
  });

  it("takes a preset by name, a definition, or neither", () => {
    expect(definitionFrom({ preset: "deal_velocity" })).toBe(PRESETS.deal_velocity.definition);
    expect(definitionFrom({})).toBe(PRESETS.pipeline_by_stage.definition);
    expect(() => definitionFrom({ preset: "everything" })).toThrow("preset must be one of");
  });
});

describe("the resolver over deals", () => {
  const deals = [
    deal({ stage: "NEW" }),
    deal({ stage: "NEW" }),
    deal({ stage: "REPLYING" }),
    deal({ stage: "WON", amount: 500_000, currency: "USD", createdAt: at("2026-10-01"), closedAt: at("2026-10-11") }),
    deal({ stage: "WON", amount: 250_000, currency: "USD", createdAt: at("2026-11-01"), closedAt: at("2026-11-21") }),
    deal({ stage: "WON", amount: 900_000, currency: "EUR", createdAt: at("2026-11-01"), closedAt: at("2026-11-05") }),
    deal({ stage: "WON", amount: 100_000, currency: "USD", createdAt: at("2024-01-01"), closedAt: at("2024-02-01") }),
    deal({ stage: "LOST", createdAt: at("2026-09-01"), updatedAt: at("2026-09-15") }),
  ];

  it("counts by stage in pipeline order", () => {
    const a = resolveDeals(normalizePanel(PRESETS.pipeline_by_stage.definition), deals, NOW);
    expect(a.points.map((p) => [p.label, p.value])).toEqual([
      ["New", 2],
      ["Replying", 1],
      ["Won", 4],
      ["Lost", 1],
    ]);
    expect(a).toMatchObject({ total: 8, scalar: 8, unit: "count", truncated: false });
  });

  it("sums revenue won by month in one currency, the most common, within the window", () => {
    const a = resolveDeals(normalizePanel(PRESETS.revenue_won_by_month.definition), deals, NOW);
    expect(a.currency).toBe("USD");
    expect(a.points.map((p) => [p.label, p.value])).toEqual([
      ["Oct 2026", 500_000],
      ["Nov 2026", 250_000],
    ]);
    expect(a).toMatchObject({ scalar: 750_000, total: 2, unit: "currency" });
    const eur = resolveDeals(normalizePanel({ ...PRESETS.revenue_won_by_month.definition, filter: { window: "year", stage: "won", currency: "EUR" } }), deals, NOW);
    expect(eur.scalar).toBe(900_000);
  });

  it("averages days to close a won deal, and closes a pre-closedAt deal at its last update", () => {
    const a = resolveDeals(normalizePanel(PRESETS.deal_velocity.definition), deals, NOW);
    expect(a).toMatchObject({ points: [], unit: "days", total: 3 });
    expect(a.scalar).toBe(Math.round(((10 + 20 + 4) / 3) * 10) / 10);
    expect(closeDate(deals[7]!)).toEqual(at("2026-09-15"));
    expect(closeDate(deals[0]!)).toBeNull();
  });

  it("keeps the most recent date buckets and the largest others when it truncates", () => {
    const many = Array.from({ length: 30 }, (_, i) => deal({ stage: "WON", closedAt: new Date(Date.UTC(2026, 0, 5 + i * 7)), createdAt: at("2025-12-01") }));
    const a = resolveDeals(normalizePanel({ source: "deals", dimension: "closed_week", measure: "count", limit: 3 }), many, NOW);
    expect(a.truncated).toBe(true);
    expect(a.points).toHaveLength(3);
    expect(a.points.at(-1)!.key > a.points[0]!.key).toBe(true);
  });

  it("opens windows where it says", () => {
    expect(windowStart("all", NOW)).toBeNull();
    expect(windowStart("quarter", NOW)).toEqual(new Date(Date.UTC(2026, 9, 1)));
    expect(windowStart("30d", NOW)).toEqual(new Date(NOW.getTime() - 30 * 86_400_000));
  });
});

describe("the resolver over signals", () => {
  const signals: SignalRow[] = [
    { kind: "REPLY", detector: "scalar", score: 90, observedAt: at("2026-12-10") },
    { kind: "REPLY", detector: "scalar", score: 70, observedAt: at("2026-12-01") },
    { kind: "FUNDING", detector: "enrichment", score: 60, observedAt: at("2026-12-02") },
    { kind: "MEETING", detector: "graph", score: 80, observedAt: at("2026-06-01") },
  ];

  it("counts by kind within 30 days, largest first", () => {
    const a = resolveSignals(normalizePanel(PRESETS.signals_by_kind.definition), signals, NOW);
    expect(a.points.map((p) => [p.label, p.value])).toEqual([
      ["Reply", 2],
      ["Funding", 1],
    ]);
  });

  it("averages score by where it was found", () => {
    const a = resolveSignals(normalizePanel({ source: "signals", dimension: "detector", measure: "avg_score" }), signals, NOW);
    expect(a.unit).toBe("score");
    expect(a.points.map((p) => [p.label, p.value])).toEqual([
      ["Admetos Graph", 80],
      ["Scalar", 80],
      ["Enrichment", 60],
    ]);
    expect(a.scalar).toBe(75);
  });
});

describe("saying what a panel leaves out", () => {
  const ans = (p: Partial<{ truncated: boolean; partial: boolean }>, n = 3) => ({
    points: Array.from({ length: n }, (_, i) => ({ key: String(i), label: String(i), value: i })),
    scalar: 0,
    total: 0,
    unit: "count" as const,
    truncated: false,
    partial: false,
    ...p,
  });

  it("says nothing when the panel shows everything", () => {
    expect(limitNote(normalizePanel(PRESETS.pipeline_by_stage.definition), ans({}))).toBeNull();
  });

  it("names which buckets it kept", () => {
    expect(limitNote(normalizePanel(PRESETS.revenue_won_by_month.definition), ans({ truncated: true }))).toBe("Latest 3 shown");
    expect(limitNote(normalizePanel(PRESETS.pipeline_by_stage.definition), ans({ truncated: true }))).toBe("First 3 shown");
    expect(limitNote(normalizePanel(PRESETS.signals_by_kind.definition), ans({ truncated: true }))).toBe("Top 3 shown");
  });

  it("says the totals are partial past the read cap, metrics included, before anything else", () => {
    expect(limitNote(normalizePanel(PRESETS.deal_velocity.definition), ans({ partial: true }, 0))).toBe("Newest 5,000 records only");
    expect(limitNote(normalizePanel(PRESETS.revenue_won_by_month.definition), ans({ partial: true, truncated: true }))).toBe("Newest 5,000 records only");
  });

  it("marks an answer partial when there are more records than it reads", async () => {
    const fake = new FakeDb();
    const db = fake.client() as unknown as PrismaClient;
    const ws = randomUUID();
    for (let i = 0; i <= MAX_ROWS; i++) fake.t.signals.push({ id: `s${i}`, userId: ws, kind: "REPLY", detector: "scalar", score: 50, observedAt: at("2026-12-01"), dedupeKey: `k${i}` });
    const a = (await answerPanel(ws, { source: "signals", dimension: "none", measure: "count" }, { db, now: NOW })).answer;
    expect(a).toMatchObject({ partial: true, total: MAX_ROWS });
    fake.t.signals.pop();
    expect((await answerPanel(ws, { source: "signals", dimension: "none", measure: "count" }, { db, now: NOW })).answer.partial).toBe(false);
  });
});

describe("closing a deal records when", () => {
  it("stamps a move into won or lost, clears a reopen, and leaves other moves alone", () => {
    expect(closedAtFor("REPLYING", "WON", NOW)).toEqual({ closedAt: NOW });
    expect(closedAtFor("WON", "LOST", NOW)).toEqual({ closedAt: NOW });
    expect(closedAtFor("WON", "ENGAGING", NOW)).toEqual({ closedAt: null });
    expect(closedAtFor("NEW", "ENRICHED", NOW)).toEqual({});
    expect(closedAtFor("WON", "WON", NOW)).toEqual({});
    expect(closedAtFor("WON", undefined, NOW)).toEqual({});
  });
});

describe("saved panels", () => {
  it("are normalized on save, answered on read, and never visible to another workspace", async () => {
    const fake = new FakeDb();
    const db = fake.client() as unknown as PrismaClient;
    const ws = randomUUID();
    const other = randomUUID();
    const p = await savePanel(ws, { title: "  Signals  ", definition: { source: "signals", dimension: "signal_kind", measure: "value" }, author: { id: "k1", label: "Agent key" } }, db);
    expect(p).toMatchObject({ title: "Signals", authorLabel: "Agent key", definition: { source: "signals", measure: "count" } });
    expect((await getPanel(ws, p.id, db)).describes).toBe("Count of signals, by kind");
    await expect(getPanel(other, p.id, db)).rejects.toThrow("Panel not found");
    await expect(deletePanel(other, p.id, db)).rejects.toThrow("Panel not found");
    expect((await listPanels(other, db)).panels).toEqual([]);
    await expect(savePanel(ws, { title: "   ", definition: {} }, db)).rejects.toThrow("needs a title");
    await deletePanel(ws, p.id, db);
    expect((await listPanels(ws, db)).panels).toEqual([]);
    const empty = await answerPanel(ws, PRESETS.pipeline_by_stage.definition, { db, now: NOW });
    expect(empty.answer).toMatchObject({ points: [], total: 0 });
  });
});
