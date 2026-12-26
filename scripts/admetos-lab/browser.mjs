// Optional browser leg of the disposable lab. The only permitted origin is
// the Next instance the harness just launched. The synthetic session arrives
// over a private pipe, never through process arguments, logs or a cookie file.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

const read = async () => {
  const chunks = [];
  for await (const part of process.stdin) chunks.push(part);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
};
const { origin, session } = await read();
const url = new URL(origin);
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.protocol, "http:");
const directory = process.env.SCALAR_LAB_SCREENS;
if (directory) mkdirSync(directory, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.SCALAR_LAB_PLAYWRIGHT);
const browser = await chromium.launch({ executablePath: process.env.SCALAR_LAB_CHROMIUM, headless: true });
let stage = "opening";
let page;
const failures = [];
async function capture(name) {
  stage = name;
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(180);
  const widths = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  assert.ok(widths[0] <= widths[1] + 1, "Unexpected horizontal overflow");
  if (directory) await page.screenshot({ path: join(directory, name + ".png"), animations: "disabled" });
}
try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 860 },
    reducedMotion: "reduce",
    locale: "en-US",
    timezoneId: "UTC",
    serviceWorkers: "block",
  });
  const cookie = session.split("; ").find((v) => v.startsWith("scalar_admetos_session="));
  assert.ok(cookie, "Expected lab session");
  await context.addCookies([
    { name: cookie.split("=")[0], value: cookie.slice(cookie.indexOf("=") + 1), url: origin, httpOnly: true },
  ]);
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  page = await context.newPage();
  page.setDefaultTimeout(14000);
  page.on("pageerror", (e) => failures.push(e.name));
  page.on("response", (r) => {
    const u = new URL(r.url());
    if (u.origin === origin && r.status() >= 400) failures.push(r.status() + " " + u.pathname);
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const text = (label) => page.getByText(label, { exact: true });
  const field = (name) => page.locator('[name="' + name + '"]');
  await page.goto(origin + "/sales?view=research", { waitUntil: "domcontentloaded" });
  await button("Enrich person").first().waitFor();
  const picker = page.getByRole("button", { name: /Switch workspace, current workspace/ });
  await capture("Research");
  await page.setViewportSize({ width: 880, height: 760 });
  await picker.click();
  await page.getByRole("link", { name: "Choose a workspace in Admetos" }).waitFor();
  await capture("Workspace-tablet");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1280, height: 860 });
  await button("Enrich person").first().click();
  await button("Review matches").click();
  await text("alex@acme.test").first().waitFor();
  await page.getByRole("link", { name: "View contact" }).waitFor();
  assert.equal(await button("Add to People").count(), 0);
  await capture("Research-review");
  await button("Close").click();
  await button("Edit limits").click();
  await field("daily").fill("0.008");
  await field("agent").fill("0.009");
  await button("Save limits").click();
  await page.getByText("Reduce the agent share", { exact: false }).waitFor();
  await field("agent").fill("0.002");
  assert.equal(await page.getByText("Reduce the agent share", { exact: false }).count(), 0);
  await button("Save limits").hover();
  await capture("Research-limits");
  await button("Save limits").click();
  await page.getByText("Research limits saved.", { exact: false }).first().waitFor();
  await text("$0.0064").first().waitFor();
  stage = "lookup";
  await page.getByRole("combobox", { name: "Task" }).selectOption("enrich");
  await field("name").fill("Jules Green");
  await field("domain").fill("acme.test");
  await field("ceiling").fill("0.002");
  await button("Authorize lookup").click();
  await text("jules@acme.test").first().waitFor();
  await capture("Research-result");
  await button("Add to People").click();
  await button("Confirm and save").click();
  const saved = page.getByRole("link", { name: "View contact", exact: true });
  await saved.waitFor();
  assert.ok((await saved.getAttribute("href")).startsWith("/crm/"));
  await page.setViewportSize({ width: 390, height: 844 });
  await saved.scrollIntoViewIfNeeded();
  await capture("Research-mobile");
  const readable = await page.locator("table tbody tr td:nth-child(5)").evaluateAll((cells) =>
    cells.every((cell) => {
      const range = document.createRange();
      range.selectNodeContents(cell);
      return range.getClientRects().length === 1 && cell.scrollWidth <= cell.clientWidth + 1;
    }),
  );
  assert.ok(readable, "Cost column wrapped a monetary value");
  await picker.click();
  await page.getByRole("link", { name: "Choose a workspace in Admetos" }).waitFor();
  await capture("Workspace-mobile");
  await page.keyboard.press("Escape");
  await button("Close").click();
  await page.getByRole("tab", { name: "Open holds", exact: true }).click();
  await text("No open holds.").waitFor();
  await page.getByRole("tab", { name: "All", exact: true }).click();
  await button("Enrich person").first().waitFor();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await capture("Research-history-mobile");
  await page.setViewportSize({ width: 1280, height: 860 });
  await button("Toggle theme").click();
  await page.locator("html.dark").waitFor();
  await page.mouse.move(1, 1);
  await capture("Research-dark");
  assert.deepEqual(failures, []);
  console.log("Browser passed: desktop, phone, dark, policy validation, wallet charge, contact, history.");
} catch (e) {
  if (page && directory)
    await page
      .screenshot({ path: join(directory, "Browser-failure.png"), animations: "disabled" })
      .catch(() => {});
  console.error(
    "Browser failure",
    stage,
    e.name,
    String(e.message).split("\n")[0].slice(0, 120),
    failures.slice(0, 4),
  );
  process.exitCode = 1;
} finally {
  await browser.close();
}
