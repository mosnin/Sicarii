// Signed, local-only check. Screens contain controls and aggregate data only.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

const chunks = [];
for await (const row of process.stdin) chunks.push(row);
const { origin, session, campaign, period } = JSON.parse(Buffer.concat(chunks).toString());
assert.equal(new URL(origin).protocol, "http:");
assert.equal(new URL(origin).hostname, "127.0.0.1");
const directory = process.env.SCALAR_LAB_SCREENS;
if (directory) mkdirSync(directory, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.SCALAR_LAB_PLAYWRIGHT);
const browser = await chromium.launch({ executablePath: process.env.SCALAR_LAB_CHROMIUM, headless: true });
const failures = [];
let stage = "Outcome arrival",
  page;
try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 860 },
    reducedMotion: "reduce",
    locale: "en-US",
    timezoneId: "UTC",
    serviceWorkers: "block",
  });
  const cookie = session.split("; ").find((s) => s.startsWith("scalar_admetos_session="));
  assert.ok(cookie);
  await context.addCookies([
    { name: cookie.split("=")[0], value: cookie.slice(cookie.indexOf("=") + 1), url: origin, httpOnly: true },
  ]);
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  page = await context.newPage();
  page.setDefaultTimeout(24000);
  page.on("pageerror", (e) => failures.push(e.name));
  page.on("response", (r) => {
    if (r.status() >= 400) failures.push([r.status(), new URL(r.url()).pathname].join(" "));
  });
  const capture = async (name, width, height) => {
    stage = name;
    if (width) await page.setViewportSize({ width, height });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(200);
    const delta = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(delta <= 1, "Horizontal page overflow");
    const visible = await page.getByRole("navigation", { name: "Breadcrumb" }).evaluate((nav) => {
      const box = nav.getBoundingClientRect();
      return [...nav.querySelectorAll(".view-title")].every((title) => {
        const item = title.getBoundingClientRect();
        return (
          item.width > 0 &&
          item.left >= box.left - 1 &&
          item.right <= box.right + 1 &&
          title.scrollWidth <= title.clientWidth + 1
        );
      });
    });
    assert.ok(visible, "Breadcrumb must fit beside the workspace controls");
    if (directory) await page.screenshot({ path: join(directory, name + ".png"), animations: "disabled" });
  };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const text = (name) => page.getByText(name, { exact: true });
  const combo = (name) => page.getByRole("combobox", { name, exact: true });
  const label = (name) => page.getByLabel(name, { exact: true });
  const link = (name) => page.getByRole("link", { name, exact: true });
  const initial = page.waitForResponse(
    (r) => r.url().endsWith("/api/numbers/outcomes") && r.status() === 200,
  );
  const ready = page.waitForResponse((r) => r.url().includes("/api/sales/stream") && r.status() === 200);
  await page.goto(origin + "/numbers?view=outcomes&campaign=" + campaign, { waitUntil: "domcontentloaded" });
  const first = await (await initial).json();
  assert.deepEqual([first.wins, first.unknown, first.mature], [8, 3, 56]);
  await text("14.3% to 19.6%").waitFor();
  await ready;
  await capture("Outcomes");
  stage = "Outcome live";
  const live = page.waitForResponse((r) => r.url().endsWith("/api/numbers/outcomes") && r.status() === 200);
  process.send("next-reply");
  const fresh = await (await live).json();
  assert.deepEqual([fresh.wins, fresh.unknown, fresh.mature], [9, 3, 56]);
  await text("16.1% to 21.4%").waitFor();
  await label("Eligible recipients").fill("200");
  await label("Target count").fill("20");
  assert.ok(await button("Calculate").isDisabled());
  await page.getByText(/^These are comparable audiences/).click();
  await button("Calculate").click();
  await text("Chance of at least 20").waitFor();
  await capture("Outcomes-plan", 1440, 970);
  await label("Target count").fill("201");
  await page.getByRole("alert").filter({ hasText: "whole counts" }).waitFor();
  assert.ok(await button("Calculate").isDisabled());
  assert.equal(await text("Chance of at least 20").count(), 0);
  await label("Target count").fill("20");
  await button("Calculate").click();
  await button("Clear").click();
  await combo("Outcome").selectOption("interested");
  await page.getByRole("heading", { name: "Interested in 14 days" }).waitFor();
  await text("Selection and match checks").click();
  await capture("Outcomes-checks", 1104, 945);
  const file = page.waitForEvent("download");
  await button("Export CSV").click();
  const download = await file;
  assert.ok(download.suggestedFilename().startsWith("scalar-interested"));
  const csv = readFileSync(await download.path(), "utf8");
  assert.ok(csv.includes("observed_outcomes") && !csv.includes("@") && csv.split("\n").length > 4);
  await download.delete();
  await combo("Count once per").selectOption("company");
  await label("Eligible companies").waitFor();
  await label("Period in days").fill("91");
  await text("Use a whole observation period of 1 to 90 days.").waitFor();
  await label("Period in days").fill("7");
  await page.getByRole("heading", { name: "Interested in 7 days" }).waitFor();
  await capture("Outcomes-company", 961, 785);
  if (!(await page.locator("html.dark").count())) await button("Toggle theme").click();
  await page.locator("html.dark").waitFor();
  await capture("Outcomes-dark", 1280, 960);
  await capture("Outcomes-tablet", 741, 920);
  await capture("Outcomes-phone", 390, 844);
  await capture("Outcomes-320", 320, 760);
  await button("Filters").click();
  await combo("Outcome").selectOption("optOut");
  await button("Hide filters").click();
  await page.getByRole("heading", { name: "Opt-outs in 7 days" }).waitFor();
  await label("Opt-out threshold").waitFor();
  await capture("Outcomes-mobile-risk", 390, 844);
  await page.setViewportSize({ width: 1280, height: 860 });
  await button("Toggle theme").click();
  await page.locator("html:not(.dark)").waitFor();
  await link("Activity").click();
  await page.getByRole("heading", { name: "Workspace credits" }).waitFor();
  await text("Match replies to first sends").waitFor();
  assert.equal(await combo("Campaign").inputValue(), campaign);
  await capture("Activity");
  await button("Custom").click();
  await label("From").waitFor();
  await capture("Activity-phone", 390, 844);
  await capture("Activity-320", 320, 760);
  await link("Match replies to first sends").click();
  await page.getByRole("heading", { name: "Direct replies in 14 days" }).waitFor();
  await button("Filters").click();
  assert.equal(await combo("Campaign").inputValue(), campaign);
  stage = "Workspace comparison";
  await page.setViewportSize({ width: 1280, height: 870 });
  await link("Workspace").click();
  await button("Download daily CSV").waitFor();
  await label("From (UTC)").fill(period.from);
  await label("Through (UTC)").fill(period.to);
  const reportEvent = (from) =>
    page.waitForResponse((r) => {
      const u = new URL(r.url());
      return u.pathname === "/api/analytics" && u.searchParams.get("from") === from && r.status() === 200;
    });
  const report = reportEvent(period.from);
  await button("Apply").click();
  const data = await (await report).json();
  assert.deepEqual([data.cohort.mature, data.cohort.replies, data.cohort.unknown], [56, 9, 3]);
  await text("16% to 21.4%").or(text("16.1% to 21.4%")).first().waitFor();
  await capture("Workspace-analytics");
  const exported = page.waitForEvent("download");
  await button("Download daily CSV").click();
  const fileDays = await exported;
  const rows = readFileSync(await fileDays.path(), "utf8")
    .trim()
    .split("\r\n")
    .map((v) => v.split(","));
  assert.equal(rows.length, 51);
  assert.equal(rows[0][0], "date_utc");
  for (const [i, item] of data.days.entries()) {
    assert.equal(rows[i + 1][0], item.day);
    for (const [j, key] of rows[0].entries()) if (j) assert.equal(Number(rows[i + 1][j]), item[key]);
  }
  await fileDays.delete();
  await text("Reply evidence").click();
  await page
    .getByRole("heading", { name: "Direct replies", exact: true })
    .evaluate((el) => el.scrollIntoView());
  await capture("Analytics-evidence");
  await page.getByRole("heading", { name: "Completed work", exact: true }).scrollIntoViewIfNeeded();
  await text("Daily activity in UTC (50)").click();
  const daily = page.getByRole("region", { name: "Daily activity", exact: true });
  await daily.scrollIntoViewIfNeeded();
  await capture("Analytics-daily");
  const dateFits = await daily
    .getByRole("rowheader")
    .first()
    .evaluate((th) => {
      const day = document.createRange();
      day.selectNodeContents(th);
      return day.getClientRects().length === 1;
    });
  assert.ok(dateFits, "Each date must occupy one line");
  await page.setViewportSize({ width: 390, height: 844 });
  await daily.evaluate((el) => {
    el.scrollIntoView({ block: "center" });
    el.scrollTo(el.scrollWidth, el.scrollHeight);
  });
  await capture("Analytics-daily-end");
  await daily.getByRole("columnheader", { name: "Date" }).waitFor();
  const anchored = await daily.evaluate((el) => {
    const region = el.getBoundingClientRect();
    const date = el.querySelector("thead th").getBoundingClientRect();
    const lastRow = el.querySelector("tbody tr:last-child th").getBoundingClientRect();
    return (
      el.scrollLeft > 0 &&
      el.scrollTop > 0 &&
      date.left >= region.left - 1 &&
      lastRow.left >= region.left - 1 &&
      date.top >= region.top - 1 &&
      lastRow.bottom <= region.bottom + 1
    );
  });
  assert.ok(anchored, "Dates and column labels remain visible when scrolling");
  await daily.evaluate((el) => el.scrollTo(0, 0));
  await page.locator("main").evaluate((el) => el.scrollTo(0, 0));
  await capture("Analytics-tablet", 844, 960);
  await capture("Analytics-phone", 390, 844);
  await capture("Analytics-320", 320, 740);
  await page
    .getByRole("heading", { name: "Direct replies", exact: true })
    .evaluate((el) => el.scrollIntoView());
  await capture("Analytics-replies-320");
  await page.locator("main").evaluate((el) => el.scrollTo(0, 0));
  await label("Reply window in days").fill("0");
  await page.getByRole("alert").filter({ hasText: "1 to 90 days" }).waitFor();
  assert.ok(await button("Apply").isDisabled());
  await button("7 days").click();
  await text("Daily activity in UTC (7)").waitFor();
  await capture("Analytics-seven", 390, 844);
  await page.setViewportSize({ width: 1280, height: 870 });
  await button("Toggle theme").click();
  await page.locator("html.dark").waitFor();
  await capture("Analytics-dark");
  await page.goBack();
  await text("Daily activity in UTC (50)").waitFor();
  await link("Review first sends by campaign").click();
  await page.getByRole("heading", { name: "Direct replies in 14 days" }).waitFor();
  assert.deepEqual(failures, []);
  console.log(
    "LAB outcome-browser",
    JSON.stringify({ live: true, weekly: true, scenarios: true, errors: 0 }),
  );
} catch (error) {
  if (directory && page)
    await page.screenshot({ path: join(directory, "Outcome-failure.png") }).catch(() => {});
  console.error(
    "Browser failure",
    stage,
    error.name,
    String(error.message).split("\n")[0].slice(0, 114),
    String(error.stack)
      .split("\n")
      .find((s) => s.includes("outcomes-browser.mjs"))
      ?.trim()
      .slice(-88),
    failures.slice(0, 3),
  );
  process.exitCode = 1;
} finally {
  await browser.close();
}
