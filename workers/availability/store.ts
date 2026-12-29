import {
  dueSlot,
  MAX_HISTORY,
  observation,
  STEP,
  PER_DAY,
  type History,
  type Observation,
  type Stage,
} from "../../src/lib/admetos/check-contract";

interface Query {
  bind(...args: (string | number)[]): Query;
  all<T>(): Promise<{ success: boolean; results: T[] }>;
}
export interface Samples {
  prepare(text: string): Query;
  batch(batch: Query[]): Promise<{ success: boolean }[]>;
}

export async function save(db: Samples, stage: Stage, row: Observation) {
  const { slot, measured, readings } = observation(row.slot, row.measured, row.readings);
  const result = await db.batch([
    db
      .prepare(
        `INSERT INTO scalar_service_samples(stage,slot,measured,readings)
      VALUES (?,?,?,?) ON CONFLICT(stage,slot) DO NOTHING`,
      )
      .bind(stage, slot, measured, JSON.stringify(readings)),
    db
      .prepare("DELETE FROM scalar_service_samples WHERE stage=? AND slot<=?")
      .bind(stage, slot - 14 * PER_DAY * STEP),
  ]);
  if (result.length !== 2 || !result.every((r) => r.success))
    throw new Error("Service observations unavailable");
}

export async function loadHistory(db: Samples, stage: Stage, at = Date.now()): Promise<History> {
  const last = dueSlot(at);
  const rows = await db
    .prepare(
      `SELECT slot, measured, readings FROM scalar_service_samples
    WHERE stage=? AND slot>? AND slot<=? ORDER BY slot DESC LIMIT ?`,
    )
    .bind(stage, last - MAX_HISTORY * STEP, last, MAX_HISTORY)
    .all<{ slot: number; measured: number; readings: string }>();
  if (!rows.success) throw new Error("Service observations unavailable");
  const samples = rows.results.map((r) => observation(r.slot, r.measured, JSON.parse(r.readings)));
  return { schema: "scalar.availability.v1", stage, at, samples };
}
