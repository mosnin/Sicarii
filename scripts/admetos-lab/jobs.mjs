// Invoke the same source functions as the scheduled Scalar jobs. Never load
// project dotenv files, connect to an external database or expose a test route.
import { createServer } from "vite";
import { join } from "node:path";
const db = process.env.SCALAR_LAB_DB;
const router = new URL(process.env.SCALAR_LAB_ROUTER);
if (
  !db ||
  router.hostname !== "127.0.0.1" ||
  !process.env.SCALAR_LIVE_POSTGRES_URL?.endsWith(encodeURIComponent(db))
)
  throw new Error("Disposable database required");
const vite = await createServer({
  configFile: false,
  envFile: false,
  appType: "custom",
  logLevel: "silent",
  cacheDir: join(db, "vite"),
  server: { middlewareMode: true, hmr: false, watch: null },
  resolve: { alias: { "@": join(process.cwd(), "src") } },
  optimizeDeps: { noDiscovery: true },
});
try {
  const { prisma } = await vite.ssrLoadModule("/src/lib/prisma.ts");
  const { consumerConfig } = await vite.ssrLoadModule("/src/lib/admetos/bus.ts");
  const { mappedOrgs, ensureSubscriptions } = await vite.ssrLoadModule("/src/lib/admetos/subscriptions.ts");
  const { drainOutbox } = await vite.ssrLoadModule("/src/lib/admetos/outbox.ts");
  try {
    const cfg = consumerConfig();
    if (!cfg) throw new Error("Missing config");
    const orgs = await mappedOrgs(prisma, cfg);
    let created = 0,
      kept = 0;
    for (const org of orgs) {
      const got = await ensureSubscriptions(prisma, cfg, org);
      if (!got.ok) throw new Error("Subscriptions: " + got.reason);
      created += got.created.length;
      kept += got.kept.length;
    }
    const result = await drainOutbox(prisma);
    const { duePlans, scheduledPlan } = await vite.ssrLoadModule("/src/lib/sales/plans/worker.ts");
    const schedules=[];
    for(const id of await duePlans()) schedules.push(await scheduledPlan(id));
    console.log("JOB", JSON.stringify({ created, kept, ...result, schedules }));
  } finally {
    await prisma.$disconnect();
  }
} finally {
  await vite.close();
}
