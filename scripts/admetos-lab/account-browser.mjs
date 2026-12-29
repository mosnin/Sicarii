// Exercise signed-out pages in a local production build only. The first
// server has no provider settings. The second uses an unreachable test realm.
// Neither browser gets a session or any external network access.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const { chromium } = createRequire(import.meta.url)("playwright");
const out = process.env.SCALAR_LAB_SCREENS;
if (out) mkdirSync(out, { recursive: true });
assert.ok(existsSync(".next/BUILD_ID"), "Run a production build first");
for (const file of [".env", ".env.production", ".env.local", ".env.production.local"])
  assert.ok(!existsSync(file), "Use a clean checkout without environment files");
const site = "https://www.tryscalar.xyz";
const browser = await chromium.launch({ headless: true, executablePath: process.env.SCALAR_LAB_CHROMIUM });
let complete = 0;
async function run(enabled) {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise((done) => listener.close(done));
  const origin = "http://127.0.0.1:" + port;
  const start = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)],
    {
      stdio: "ignore",
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        NODE_ENV: "production",
        NEXT_TELEMETRY_DISABLED: "1",
        NEXT_PUBLIC_APP_URL: site,
        ...(enabled
          ? {
              ADMETOS_ISSUER: "https://accounts.fixture.test",
              ADMETOS_CLIENT_ID: "lab",
              ADMETOS_CLIENT_SECRET: randomBytes(32).toString("base64url"),
            }
          : {}),
      },
    },
  );
  const close = once(start, "close");
  const context = await browser.newContext({
    reducedMotion: "reduce",
    locale: "en-US",
    serviceWorkers: "block",
  });
  try {
    for (let i = 0; i < 100; i++) {
      const res = await fetch(origin + "/sign-in?error=admetos", { redirect: "manual" }).catch(() => null);
      if (res?.ok) break;
      assert.ok(start.exitCode === null && i < 99, "Local account server unavailable");
      await delay(150);
    }
    const problems = [];
    await context.route("**/*", (route) => {
      if (new URL(route.request().url()).origin === origin) return route.continue();
      problems.push("external request");
      return route.abort();
    });
    const page = await context.newPage();
    page.on("pageerror", () => problems.push("page error"));
    page.on("response", (r) => {
      if (r.status() >= 400) problems.push("status " + r.status());
    });
    const path = "/sign-in?redirect_url=" + encodeURIComponent("/sales?view=tasks");
    if (enabled) {
      const res = await fetch(origin + path, { redirect: "manual" });
      assert.equal(res.status, 307);
      const login = new URL(res.headers.get("location"), origin);
      assert.equal(login.pathname, "/api/auth/admetos/login");
      assert.equal(login.searchParams.get("redirect_url"), "/sales?view=tasks");
    }
    const cases = enabled
      ? [
          ["Mismatch", "admetos_workspace", "Choose your workspace", "Choose in Admetos"],
          ["Link", "admetos_linked", "Use your linked account", "Continue with Admetos"],
          ["Retry", "admetos", "Sign in to Scalar", "Continue with Admetos"],
          ["Unknown", "constructor", "Sign in to Scalar", "Continue with Admetos"],
        ]
      : [["Closed", "", "Sign-in unavailable", "Check again"]];
    for (const [state, error, title, action] of cases) {
      await page.goto(origin + path + (error ? "&error=" + error : ""), { waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { name: title, exact: true }).waitFor();
      const primary = page.getByRole("link", { name: action, exact: true });
      const dest = new URL(await primary.getAttribute("href"), origin);
      assert.equal(dest.origin, origin);
      assert.equal(dest.pathname, enabled ? "/api/auth/admetos/login" : "/sign-in");
      assert.equal(dest.searchParams.get("redirect_url"), "/sales?view=tasks");
      assert.equal(dest.searchParams.get("switch"), state === "Mismatch" ? "1" : null);
      const guide = page.getByRole("link", {
        name: enabled ? "Account help" : "Admin setup guide",
        exact: true,
      });
      assert.equal(
        await guide.getAttribute("href"),
        "https://docs.admetos.si/scalar/" + (enabled ? "access" : "install"),
      );
      assert.equal(await guide.getAttribute("referrerpolicy"), "no-referrer");
      for (const [width, height, mode] of [
        [1280, 800, "light"],
        [320, 640, "light"],
        [390, 760, "dark"],
      ]) {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme: mode });
        await page.evaluate(async (dark) => {
          document.documentElement.classList.toggle("dark", dark);
          await document.fonts.ready;
        }, mode === "dark");
        await page.waitForTimeout(160);
        const fits = await page.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth &&
            document.documentElement.scrollHeight <= innerHeight + 1,
        );
        assert.ok(fits, "Recovery controls should fit at " + width);
        assert.ok((await primary.isVisible()) && (await guide.isVisible()));
        if (out)
          await page.screenshot({
            path: join(out, "Access-" + state + "-" + width + ".png"),
            animations: "disabled",
          });
        complete++;
      }
      if (!enabled) {
        await primary.click();
        await page.getByRole("heading", { name: title }).waitFor();
      }
    }
    await page.goto(
      origin + "/sign-in?error=admetos&redirect_url=" + encodeURIComponent("https://other.example.org/"),
    );
    assert.ok(!(await page.locator("main").innerHTML()).includes("other.example.org"));
    assert.deepEqual(problems, []);
  } finally {
    await context.close();
    start.kill("SIGTERM");
    await close;
  }
}

try {
  await run(false);
  await run(true);
  console.log("LAB signed-out", JSON.stringify({ layouts: complete, externalRequests: 0 }));
} finally {
  await browser.close();
}
