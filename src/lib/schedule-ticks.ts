import { prisma } from "@/lib/prisma";

type Schedule = {
  id: string;
  userId: string;
  frequency: string;
  nextRunAt: Date | null;
  updatedAt: Date;
};

export function intervalMs(frequency: string) {
  return (frequency === "weekly" ? 168 : frequency === "hourly" ? 1 : 24) * 3_600_000;
}

// Only the winner of a slot can reserve funds. Collapse missed slots, keep
// cadence anchored to the previous schedule and never requeue a spent tick.
export async function claimSlot(kind: "monitor" | "research", row: Schedule, now: Date) {
  const { id, userId, nextRunAt, updatedAt } = row;
  if (!nextRunAt || +now < +nextRunAt) return null;
  const step = intervalMs(row.frequency);
  const next = new Date(+nextRunAt + (1 + Math.floor((+now - +nextRunAt) / step)) * step);
  const data = { nextRunAt: next };
  const where = { id, userId, active: true, nextRunAt, updatedAt };
  const saved =
    kind === "monitor"
      ? await prisma.intentMonitor.updateMany({ where, data })
      : await prisma.researchSchedule.updateMany({ where, data });
  if (!saved.count) return null;
  const key = [kind, id, nextRunAt.toISOString()].join(":");
  async function completed() {
    const where = { id, userId, nextRunAt: next, OR: [{ lastRunAt: null }, { lastRunAt: { lt: now } }] };
    const data = { lastRunAt: now };
    if (kind === "monitor") await prisma.intentMonitor.updateMany({ where, data });
    else await prisma.researchSchedule.updateMany({ where, data });
  }
  return { key, next, completed };
}
