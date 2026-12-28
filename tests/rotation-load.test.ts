import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { laneLimits } from "@/lib/outreach/partitions";
import { rotate, planDelivery } from "@/lib/outreach/rotation";
import { rowTurns } from "@/lib/outreach/row-turns";
import { queueHealth } from "@/lib/outreach/queue-health";
import { dueMessages } from "@/lib/outreach/sender";

// Use a disposable database with a separate port and no mail credentials.
// All callbacks below only record selection. There is no provider path.
const isolated =
  process.env.SCALAR_MEASURE_MAIL === "1" &&
  process.env.SCALAR_LOCAL_FIXTURE === "1" &&
  process.env.SCALAR_TEST_DB === "1" &&
  process.env.POSTGRES_PRISMA_URL === "postgresql://scalar@127.0.0.1:55495/scalar_test";

function stats(times: number[]) {
  const values = times.slice().sort((a, b) => a - b);
  const at = (q: number) => Math.round(values[Math.ceil(values.length * q) - 1] * 10) / 10;
  return { samples: values.length, median: at(0.5), p95: at(0.95), max: at(1) };
}

it.skipIf(!isolated)(
  "measures durable turns with one deep queue, paused workspaces and overlapping workers",
  async () => {
    const prefix = randomUUID() + "-";
    const id = (n: number) => prefix + String(n).padStart(5, "0");
    const issuer = "https://accounts-" + randomUUID() + ".test";
    const users = Array.from({ length: 5001 }, (_, i) => id(i));
    const now = new Date();
    vi.stubEnv("ADMETOS_ISSUER", issuer);
    try {
      await prisma.user.createMany({
        data: users.map((v) => ({ id: v, clerkId: v, email: v + "@example.invalid" })),
      });
      await prisma.admetosWorkspace.createMany({
        data: users.map((workspaceId) => ({ issuer, workspaceId, orgId: "org_" + workspaceId })),
      });
      await prisma.contact.createMany({
        data: users.map((v) => ({ id: v, userId: v, email: v + "@example.invalid" })),
      });
      await prisma.outreachSettings.createMany({
        data: users.map((userId, i) => ({ userId, sendingPaused: i >= 4000 })),
      });
      const rows = await prisma.$executeRaw`
      INSERT INTO outbound_emails
        (id,"userId","contactId",kind,status,"toAddr",subject,body,"createdAt","approvedAt","updatedAt")
      SELECT v||'-'||n,v,v,'COLD','APPROVED','fixture@example.invalid','Fixture','Fixture',
         ${now}::timestamp-interval '90 days',${now}::timestamp-(n+5)*interval '1 minute',${now}::timestamp
      FROM (SELECT ${prefix}||lpad(i::text,5,'0') v,i FROM generate_series(0,5000) i) ws
        CROSS JOIN LATERAL generate_series(1,CASE i WHEN 0 THEN 100000 ELSE 16 END) AS n`;
      expect(rows).toBe(180000);
      await prisma.$executeRaw`ANALYZE outbound_emails`;
      await prisma.$executeRaw`ANALYZE admetos_workspaces`;
      await prisma.$executeRaw`ANALYZE outreach_settings`;
      const first = performance.now();
      const pages = await Promise.all(
        Array.from({ length: 8 }, () => rotate({ queue: "delivery", size: 500, now })),
      );
      const selectionMs = Math.round(performance.now() - first);
      expect(pages.flat().sort()).toEqual(users.slice(0, 4000));
      const all = new Set<string>();
      const next = performance.now();
      const pass = await rowTurns({
        queue: "delivery",
        now,
        limit: 500,
        tenantLimit: 500,
        perTenant: 20,
        end: performance.now() + 120000,
        visit: async (owner) => {
          all.add(owner);
        },
      });
      const rowMs = Math.round(performance.now() - next);
      expect(pass).toMatchObject({ attempts: 500, tenants: 500, errors: 0, interrupted: false });
      expect(all.size).toBe(500);
      const scan: number[] = [];
      const summary: number[] = [];
      for (let i = 0; i < 21; i++) {
        const start = performance.now();
        const due = await dueMessages(id(0), now, 20);
        const half = performance.now();
        const queues = await queueHealth(prisma, id(0), now);
        const end = performance.now();
        expect(queues.find((q) => q.queue === "delivery")?.due).toBe(100000);
        expect(due).toHaveLength(20);
        expect(due[0].id).toBe(id(0) + "-100000");
        if (i) {
          scan.push(half - start);
          summary.push(end - half);
        }
      }
      console.log(
        "MAIL_LOAD",
        JSON.stringify({
          users: users.length,
          rows,
          selectionMs,
          rowMs,
          offers: pass.attempts,
          headMs: stats(scan),
          overviewMs: stats(summary),
        }),
      );
      // The callback stops on the first admitted row. It never reaches a
      // provider or the send engine. All rows stay eligible across passes.
      for (const count of [1, 8, 16, 32]) {
        const reached = new Set<string>();
        const passes: number[] = [];
        const times: number[] = [];
        const setup = performance.now();
        const plan = await planDelivery(count, now);
        const planningMs = Math.round(performance.now() - setup);
        expect(plan.active.length).toBe(count);
        const groups = await prisma.$queryRaw<
          { size: number }[]
        >`SELECT count(*)::int size FROM admetos_workspaces w JOIN outreach_settings s ON w."workspaceId"=s."userId"
           WHERE w.issuer=${issuer} AND NOT s."sendingPaused"
           GROUP BY (pg_catalog.hashtext(w."workspaceId") & ${count - 1}::int)`;
        const maximum = Math.max(...groups.map((g) => g.size));
        const min = Math.min(...groups.map((g) => g.size));
        for (let tick = 0; tick < Math.ceil(maximum / 500); tick++) {
          const start = performance.now();
          const offered: string[] = [];
          const outcomes = await Promise.all(
            plan.active.map((index) => {
              const lane = { count, index };
              const { attempts, tenantLimit, perTenant } = laneLimits(lane);
              return rowTurns({
                queue: "delivery",
                lane,
                now,
                limit: attempts,
                tenantLimit,
                perTenant,
                end: start + 40000,
                visit: async (owner) => {
                  offered.push(owner);
                  reached.add(owner);
                  return "stop" as const;
                },
              });
            }),
          );
          times.push(Math.round(performance.now() - start));
          expect(outcomes.every((o) => !o.interrupted && !o.errors)).toBe(true);
          expect(offered.length).toBe(groups.reduce((n, v) => n + Math.min(500, v.size), 0));
          expect(new Set(offered).size).toBe(offered.length);
          passes.push(reached.size);
          if (reached.size === 4000) break;
        }
        expect([...reached].sort()).toEqual(users.slice(0, 4000));
        expect(passes.length).toEqual(Math.ceil(maximum / 500));
        console.log("MAIL_PARTITIONS", JSON.stringify({ count, min, maximum, planningMs, times, passes }));
      }
    } finally {
      vi.unstubAllEnvs();
      await prisma.outboundEmail.deleteMany({ where: { id: { startsWith: prefix } } });
      await prisma.user.deleteMany({ where: { id: { startsWith: prefix } } });
      await prisma.salesRotation.deleteMany({ where: { afterWorkspaceId: { startsWith: prefix } } });
      await prisma.salesMailWave.deleteMany({ where: { issuer } });
    }
  },
  300000,
);
