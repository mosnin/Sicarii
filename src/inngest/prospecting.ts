// Prospecting background work: hourly, profile a few never-profiled or stale
// (90+ days) companies per tenant that confirmed at least one signal. Free
// (no paid provider); bounded per tenant and per run so one big CRM can't
// starve the rest.

import { inngest } from "@/lib/inngest";
import { prisma } from "@/lib/prisma";
import { dueForProfile, profileEntity, REPROFILE_AFTER_DAYS } from "@/lib/prospecting/profile";

const PER_TENANT = Number(process.env.PROSPECTING_PROFILES_PER_TENANT ?? 10) || 10;
const MAX_TENANTS = 200;

export const profileStaleEntities = inngest.createFunction(
  {
    id: "prospecting-profile-entities",
    name: "Profile company websites for confirmed signals",
    triggers: [{ cron: "40 * * * *" }], // 40 min past every hour (offset from the other crons)
  },
  async () => {
    const tenants = await prisma.outreachSettings.findMany({
      where: { NOT: { confirmedSignals: { isEmpty: true } } },
      select: { userId: true },
      take: MAX_TENANTS,
    });
    let profiled = 0;
    let failed = 0;
    for (const t of tenants) {
      const due = await dueForProfile(t.userId, PER_TENANT);
      for (const e of due) {
        try {
          await profileEntity(t.userId, e.id);
          profiled++;
        } catch (err) {
          failed++;
          // Back off a week so one bad record isn't retried every hour.
          await prisma.entity
            .updateMany({ where: { id: e.id, userId: t.userId }, data: { profiledAt: new Date(Date.now() - (REPROFILE_AFTER_DAYS - 7) * 86_400_000) } })
            .catch(() => undefined);
          console.warn("[prospecting] profile failed", e.id, err instanceof Error ? err.message : err);
        }
      }
    }
    return { tenants: tenants.length, profiled, failed };
  },
);

export const prospectingFunctions = [profileStaleEntities];
