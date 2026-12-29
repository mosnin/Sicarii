// Run from the Scalar checkout. PostgreSQL listens on a private socket
// only. Child processes receive no application environment or credentials.
import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { verifyStorage } from "../verify-storage.mjs";

const script = fileURLToPath(import.meta.url);
const root = resolve(dirname(script), "../..");
const port = 54215;
const roles = ["research", "qualify", "draft", "review"];
const silent = { stdio: "ignore" };
if (process.send) {
  const { createServer } = await import("vite");
  const socket = process.env.SCALAR_LOAD_DIR;
  if (!socket || !process.env.POSTGRES_PRISMA_URL?.endsWith(encodeURIComponent(socket)))
    throw new Error("Expected local test socket");
  const vite = await createServer({
    root,
    configFile: false,
    envFile: false,
    appType: "custom",
    logLevel: "silent",
    cacheDir: join(socket, "vite-" + process.pid),
    server: { middlewareMode: true, hmr: false, watch: null },
    resolve: { alias: { "@": join(root, "src") } },
    optimizeDeps: { noDiscovery: true },
  });
  const work = await vite.ssrLoadModule("/src/lib/sales/work.ts");
  const { prisma } = await vite.ssrLoadModule("/src/lib/prisma.ts");
  const limits = await vite.ssrLoadModule("/src/lib/rate-limit.ts");
  assert(limits.isDurableRateLimit(), "Expected shared backend");
  const { createWindowCounter } = await vite.ssrLoadModule("/src/lib/rate-windows.ts");
  const queries = { single: 0, coalesced: 0 };
  const counters = {
    single: createWindowCounter(1, () => queries.single++),
    coalesced: createWindowCounter(128, () => queries.coalesced++),
  };
  process.on("message", async ({ id, method, actor, input }) => {
    const start = performance.now();
    try {
      assert(
        [
          "limit",
          "single",
          "coalesced",
          "totals",
          "addTasks",
          "createProject",
          "claimTasks",
          "reportTasks",
          "capacity",
          "readWork",
        ].includes(method),
      );
      const result =
        method === "limit"
          ? await limits.checkRateLimit(input.key, input.total, input.window)
          : method === "totals"
            ? queries
            : Object.hasOwn(counters, method)
              ? await counters[method](input.key, input.total, input.window)
              : await work[method](actor, input);
      process.send?.({ id, result, ms: performance.now() - start });
    } catch (e) {
      process.send?.({ id, error: String(e.message).slice(0, 220), status: e.status });
    }
  });
  process.once("disconnect", async () => {
    await prisma.$disconnect();
    await vite.close();
  });
  process.send({ ready: true });
} else {
  const count = Number(process.argv[2] ?? 400);
  const projects = Number(process.argv[3] ?? 2);
  const replicas = Number(process.argv[4] ?? 4);
  if (
    !Number.isInteger(count) ||
    count < 1 ||
    count > 2500 ||
    !Number.isInteger(projects) ||
    projects < 1 ||
    projects > 8 ||
    !Number.isInteger(replicas) ||
    replicas < 2 ||
    replicas > 8
  )
    throw new Error("Use 1 to 2500 accounts per project, 1 to 8 projects, and 2 to 8 processes.");
  const pg =
    process.env.SCALAR_PG_BIN ?? execFileSync("pg_config", ["--bindir"], { encoding: "utf8" }).trim();
  const dir = mkdtempSync(join(tmpdir(), "scalar-project-"));
  const db = join(dir, "data");
  const ctl = (...args) => execFileSync(join(pg, "pg_ctl"), ["-D", db, ...args], silent);
  const children = [];
  const timings = {};
  let active = false;
  const client = new Client({ host: dir, port, user: "scalar", database: "postgres" });
  async function node() {
    const child = fork(script, [], {
      cwd: root,
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        TMPDIR: dir,
        SCALAR_LOAD_DIR: dir,
        SCALAR_RATE_LIMIT_BACKEND: "postgres",
        POSTGRES_PRISMA_URL:
          "postgresql://scalar@localhost:" +
          port +
          "/postgres?connection_limit=6&host=" +
          encodeURIComponent(dir),
        DO_NOT_TRACK: "1",
        NEXT_TELEMETRY_DISABLED: "1",
      },
    });
    const stopped = new Promise((resolve) => child.once("exit", resolve));
    children.push({ child, stopped });
    const pending = new Map();
    let ready, failed;
    const initialized = new Promise((res, rej) => {
      ready = res;
      failed = rej;
    });
    child.on("message", (m) => {
      if (m.ready) return ready();
      const cb = pending.get(m.id);
      if (!cb) return;
      pending.delete(m.id);
      cb(m);
    });
    child.once("exit", (code) => {
      failed(new Error("Replica exited " + code));
      for (const cb of pending.values()) cb({ error: "Replica stopped" });
    });
    await initialized;
    return (method, actor, input) =>
      new Promise((resolve, reject) => {
        const id = randomUUID();
        const timeout = setTimeout(() => {
          pending.delete(id);
          reject(new Error(method + " timed out"));
        }, 30000);
        pending.set(id, (m) => {
          clearTimeout(timeout);
          if (m.error) return reject(new Error(method + " " + m.error));
          (timings[method] ??= []).push(m.ms);
          resolve(m.result);
        });
        child.send({ id, method, actor, input });
      });
  }
  try {
    execFileSync(
      join(pg, "initdb"),
      ["-D", db, "-U", "scalar", "-A", "trust", "-E", "UTF8", "--locale=C"],
      silent,
    );
    ctl("-l", join(dir, "postgres.log"), "-o", "-p " + port + " -k " + dir + " -h ''", "-w", "start");
    active = true;
    await client.connect();
    await client.query(readFileSync(join(root, "prisma/supabase-setup.sql"), "utf8"));
    const storage = await verifyStorage(client);
    assert.ok(storage.ok, "Apply the matching schema before running the load test.");
    const agents = await Promise.all(Array.from({ length: replicas }, node));
    const userId = randomUUID();
    // Race separate processes against a single rate window. Leave room
    // around time boundaries even on a slow machine.
    const window = [86400000, 80000000, 70123456].find((ms) => ms - (Date.now() % ms) > 180000);
    assert.ok(window);
    const total = 64;
    const rateStart = performance.now();
    const sample = await Promise.all(
      Array.from({ length: 512 }, (_, i) =>
        agents[i % replicas]("limit", {}, { key: "fixture:" + userId, total, window }),
      ),
    );
    const admitted = sample.filter((r) => r.success);
    assert.equal(admitted.length, total);
    assert.equal(new Set(admitted.map((r) => r.remaining)).size, total);
    assert.equal(new Set(sample.map((r) => r.resetAt)).size, 1);
    assert.equal(sample.filter((r) => !r.success && r.remaining === 0).length, 512 - total);
    const windowRace = {
      calls: sample.length,
      admitted: admitted.length,
      elapsedMs: Math.round(performance.now() - rateStart),
    };
    const stored = await client.query("SELECT bucket,used FROM scalar_rate_windows");
    assert.equal(stored.rowCount, 1);
    assert.equal(stored.rows[0].used, total);
    assert.ok(!stored.rows[0].bucket.includes(userId));
    const pairs = Number(process.argv[5] ?? 0);
    assert(Number.isInteger(pairs) && pairs >= 0 && pairs <= 50);
    const windows = [];
    if (pairs) {
      async function calls(mode) {
        const counts = await Promise.all(agents.map((run) => run("totals", {}, {})));
        return counts.reduce((sum, v) => sum + v[mode], 0);
      }
      async function trial(mode) {
        const key = randomUUID();
        const before = await calls(mode);
        const begin = performance.now();
        const results = await Promise.all(
          Array.from({ length: 512 }, (_, i) => agents[i % replicas](mode, {}, { key, total, window })),
        );
        const ms = Math.round((performance.now() - begin) * 10) / 10;
        const commands = (await calls(mode)) - before;
        assert.equal(new Set(results.map((r) => r.resetAt)).size, 1);
        assert.deepEqual(
          results
            .filter((t) => t.success)
            .map((t) => t.remaining)
            .sort((a, b) => a - b),
          Array.from({ length: total }, (_, i) => i),
        );
        assert.equal(results.filter((t) => !t.success && t.remaining === 0).length, 512 - total);
        if (mode === "single") assert.equal(commands, 512);
        assert.ok(commands >= replicas && commands <= 512);
        return { commands, ms };
      }
      // Warm both paths. Alternate which path goes first in each pair.
      await trial("single");
      await trial("coalesced");
      for (let i = 0; i < pairs; i++) {
        const pair = {};
        for (const mode of i % 2 ? ["single", "coalesced"] : ["coalesced", "single"])
          pair[mode] = await trial(mode);
        windows.push(pair);
      }
    }
    await client.query(
      'INSERT INTO users(id,"clerkId",email,"updatedAt") VALUES($1,$1,$2,CURRENT_TIMESTAMP)',
      [userId, userId + "@example.invalid"],
    );
    await client.query(
      'INSERT INTO admetos_workspaces(id,"workspaceId",issuer,"orgId") VALUES($1,$1,$2,$1)',
      [userId, "https://local.invalid"],
    );
    const actor = (n) => ({ userId, actor: "mcp:admetos:agt_test_" + String(n).padStart(8, "0") });
    const start = performance.now();
    let slotPeak = 0,
      reportRetries = 0,
      pullRetries = 0;
    const service = await Promise.all(
      Array.from({ length: projects }, async (_, project) => {
        const run = agents[project % replicas],
          slots = 64;
        const { id: projectId } = await run("createProject", actor(project), {
          key: "load" + project,
          name: "Synthetic queue",
          slots,
        });
        for (let base = 0; base < count; base += 25) {
          const tasks = Array.from({ length: Math.min(25, count - base) }, (_, j) => {
            const key = (n) => "account-" + (base + j) + "-" + n;
            return roles.map((kind, index) => ({
              key: key(index),
              title: "Synthetic " + kind,
              kind,
              dependsOn: index ? [key(index - 1)] : [],
              estimateSeconds: index + 1,
            }));
          }).flat();
          const res = await run("addTasks", actor(project), { projectId, tasks });
          assert.equal(res.added, tasks.length);
        }
        const plan = await run("capacity", actor(project), { projectId });
        assert.equal(plan.open, count * 4);
        assert.equal(plan.critical, 10);
        const seen = new Set(),
          done = new Set();
        let rounds = 0;
        const t0 = performance.now();
        while (seen.size < 4 * count) {
          const key = "round-" + rounds++;
          // Process-local FIFO alone cannot arbitrate between these requests.
          const grants = await Promise.all(
            Array.from({ length: 8 }, async (_, i) => {
              const owner = actor(1000 * project + rounds * 8 + i);
              const claim = { projectId, requestKey: key, count: 16 };
              const a = agents[(project + i) % replicas],
                b = agents[(project + i + 1) % replicas];
              const [l, r] = await Promise.all([
                a("claimTasks", owner, claim),
                b("claimTasks", owner, claim),
              ]);
              pullRetries++;
              assert.notEqual(l.replayed, r.replayed);
              assert.deepEqual(l.tasks, r.tasks);
              for (const task of l.tasks) {
                assert(!seen.has(task.id), "duplicate ownership");
                seen.add(task.id);
                const stage = roles.indexOf(task.kind);
                if (stage > 0)
                  assert(done.has(task.requestKey.replace(/\d+$/, String(stage - 1))), "early admission");
              }
              return { a, b, owner, tasks: l.tasks };
            }),
          );
          const leased = grants.reduce((n, g) => n + g.tasks.length, 0);
          assert(leased > 0 && leased <= slots, "slot limit or deadlock");
          slotPeak = Math.max(leased, slotPeak);
          await Promise.all(
            grants
              .filter((g) => g.tasks.length)
              .map(async ({ a, b, owner, tasks }) => {
                const results = tasks.map((t) => ({
                  taskId: t.id,
                  revision: t.revision,
                  state: "done",
                  result: "local:verified",
                }));
                const report = { projectId, results };
                const [x, y] = await Promise.all([
                  a("reportTasks", owner, report),
                  b("reportTasks", owner, report),
                ]);
                reportRetries++;
                assert.equal(x.replayed + y.replayed, tasks.length);
                assert.deepEqual(x.tasks, y.tasks);
                tasks.forEach((t) => done.add(t.requestKey));
              }),
          );
        }
        const status = await run("readWork", actor(project), { projectId });
        assert.equal(done.size, 4 * count);
        assert.deepEqual(status.counts, { done: 4 * count });
        return { rounds, tasks: seen.size, executionMs: Math.round(performance.now() - t0) };
      }),
    );
    const elapsedMs = Math.round(performance.now() - start);
    const {
      rows: [check],
    } = await client.query(`
     SELECT count(*)::int AS total,
     count(*) FILTER(WHERE attempts<>1 OR state<>'done')::int AS invalid,
     count(*) FILTER(WHERE receipts<>revision+1)::int AS gaps
     FROM (SELECT t.id,t.attempts,t.state,t.revision,count(r.id) AS receipts
       FROM scalar_sales_tasks t JOIN scalar_sales_receipts r ON r."taskId"=t.id GROUP BY t.id) q`);
    assert.deepEqual(check, { total: projects * 4 * count, invalid: 0, gaps: 0 });
    const latency = Object.fromEntries(
      Object.entries(timings).map(([op, values]) => {
        values.sort((a, b) => a - b);
        const q = (p) => Math.round(values[Math.ceil(values.length * p) - 1] * 10) / 10;
        return [op, { calls: values.length, p50: q(0.5), p95: q(0.95), p99: q(0.99) }];
      }),
    );
    console.log(
      JSON.stringify({
        simulation: "local-postgres",
        replicas,
        projects,
        accountsPerProject: count,
        windowRace,
        ...(windows.length ? { windows } : {}),
        service,
        elapsedMs,
        tasksPerSecond: Math.round((1000 * check.total) / elapsedMs),
        pullRetries,
        reportRetries,
        slotPeak,
        check,
        latencyMs: latency,
      }),
    );
  } finally {
    for (const { child } of children) if (child.connected) child.disconnect();
    await Promise.all(children.map(({ stopped }) => stopped));
    await client.end();
    if (active) ctl("-w", "stop", "-m", "fast");
    rmSync(dir, { recursive: true, force: true });
  }
}
