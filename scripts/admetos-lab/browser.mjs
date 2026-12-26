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
  await button("Toggle theme").click();
  await page.locator("html:not(.dark)").waitFor();
  await page.goto(origin + "/sales", { waitUntil: "domcontentloaded" });
  await button("New project").click();
  await field("name").fill("Account validation");
  await field("slots").fill("2");
  await button("New project").click();
  await text("Account validation").waitFor();
  await capture("Projects");
  await text("Account validation").click();
  await button("Add tasks").click();
  await page.getByRole("tab", { name: "Account review", exact: true }).click();
  await field("titles").fill("northwind.example\ncontoso.example");
  await field("minutes").fill("10");
  await text("8 tasks across 2 accounts").waitFor();
  await capture("Task-compose");
  await button("Add to project").click();
  await page.getByRole("status").filter({ hasText: "8 added." }).first().waitFor();
  await button("Capacity").click();
  await text("Critical path").waitFor();
  await text("40m").first().waitFor();
  await page.mouse.move(1, 1);
  await capture("Task-plan");
  await button("Compare 4 slots").click();
  await button("Apply 4 slots").click();
  await page.getByRole("status").filter({ hasText: "Slot limit updated." }).first().waitFor();
  await button("Hide capacity").click();
  const first = "northwind.example / Verify company and buyer evidence";
  const next = "northwind.example / Check fit and contact restrictions";
  const queue = page.getByRole("list").filter({ has: button(first) });
  const titles = await queue.getByRole("listitem").allTextContents();
  assert.equal(titles.length, 8);
  assert.ok(titles[0].includes(first));
  assert.ok(titles[1].includes("contoso.example / Verify company"));
  await capture("Task-ready");
  await button(first).first().click();
  await button("Claim this task").click();
  await page.getByRole("dialog").locator('[name="result"]').waitFor();
  const link = page.url();
  assert.ok(new URL(link).searchParams.get("task"));
  await capture("Task-inspect");
  await page.getByRole("dialog").getByLabel("Result state").selectOption("held");
  await field("result").fill("Review the company domain");
  await button("Save result").click();
  await button("Requeue").waitFor();
  await page.goto(link, { waitUntil: "domcontentloaded" });
  await button("Requeue").click();
  await field("evidence").fill("Reviewed the domain with the seller");
  await page.getByRole("dialog").locator("label").filter({ hasText: "I checked for previous sends" }).click();
  await button("Return to queue").click();
  await button("Claim this task").click();
  await field("result").fill("Employer confirmed from account record");
  await button("Save result").click();
  await page.getByRole("dialog").getByText("Requeued", { exact: true }).waitFor();
  await page.getByRole("dialog").getByText("Result recorded.", { exact: true }).waitFor();
  await capture("Task-recorded");
  await page.getByRole("dialog").getByRole("button", { name: next, exact: true }).click();
  await button("Claim this task").waitFor();
  await page
    .getByRole("dialog")
    .getByText("Employer confirmed from account record", { exact: true })
    .waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await capture("Task-mobile");
  await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.locator("select[aria-label='Filter task type']").selectOption("qualify");
  await page.getByRole("link", { name: "All 2", exact: true }).waitFor();
  await page.getByPlaceholder("Find a task").fill("northwind");
  await page.getByRole("button", { name: "Search", exact: true }).last().click();
  await page.getByRole("link", { name: "All 1", exact: true }).waitFor();
  const statuses = page.getByRole("navigation", { name: "Filter tasks" });
  async function checkQueueNavigation() {
    const size = await statuses.evaluate((nav) => [
      nav.scrollWidth,
      nav.clientWidth,
      nav.querySelectorAll("a").length,
    ]);
    assert.equal(size[2], 6);
    assert.ok(size[0] <= size[1] + 1, "The status bar should show its last item");
  }
  await checkQueueNavigation();
  await capture("Task-filter-mobile");
  await page.setViewportSize({ width: 320, height: 720 });
  await checkQueueNavigation();
  await capture("Task-filter-small");
  const deskSize = await page
    .getByRole("navigation", { name: "Sales desk" })
    .evaluate((nav) => [nav.scrollWidth, nav.clientWidth]);
  assert.ok(deskSize[0] <= deskSize[1] + 1, "All sales views must be visible");
  await page.setViewportSize({ width: 390, height: 844 });
  await text("Clear filters").click();
  await button("Capacity").click();
  await text("Critical path").waitFor();
  await capture("Task-plan-mobile");
  await button("Toggle theme").click();
  await page.locator("html.dark").waitFor();
  await page.setViewportSize({ width: 1280, height: 860 });
  await capture("Task-plan-dark");
  await button("Hide capacity").click();
  await button("Claim next").click();
  await button("Save result").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await button("Assigned to me").click();
  await page.getByRole("link", { name: "In progress 1", exact: true }).waitFor();
  await capture("Task-mine-dark");
  await page.goto(origin + "/settings?tab=agent", { waitUntil: "domcontentloaded" });
  await text("Project graph").first().waitFor();
  await text("Service not connected").first().waitFor();
  const toggle = page.getByRole("switch", { name: "Share work with Neo4j" });
  assert.equal(await toggle.isEnabled(), false);
  await toggle.scrollIntoViewIfNeeded();
  await capture("Graph-settings");
  await page.setViewportSize({ width: 390, height: 844 });
  await toggle.scrollIntoViewIfNeeded();
  await capture("Graph-mobile");
  const audit = page.getByRole("table", { name: "Agent calls" });
  await audit.scrollIntoViewIfNeeded();
  const fits = await audit.evaluate((table) => table.scrollWidth <= table.parentElement.clientWidth + 1);
  assert.ok(fits, "Agent calls should fit on a phone");
  await capture("Audit-mobile");
  assert.deepEqual(failures, []);
  console.log(
    "Browser passed: desktop, phone, dark, policy validation, wallet charge, contact, history, dependency release, capacity, filter, task links.",
  );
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
