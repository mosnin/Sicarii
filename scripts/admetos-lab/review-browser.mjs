// Signed, local-only check. Screens contain controls and aggregate data only.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

const chunks = [];
for await (const row of process.stdin) chunks.push(row);
const { origin, session, campaign } = JSON.parse(Buffer.concat(chunks).toString());
assert.equal(new URL(origin).protocol, "http:");
assert.equal(new URL(origin).hostname, "127.0.0.1");
const directory = process.env.SCALAR_LAB_SCREENS;
if (directory) mkdirSync(directory, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.SCALAR_LAB_PLAYWRIGHT);
const browser = await chromium.launch({ executablePath: process.env.SCALAR_LAB_CHROMIUM, headless: true });
const failures = [];
let stage = "Outbox arrival",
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
    if (r.status() >= 400 && !(r.status() === 409 && r.request().method() === "PATCH"))
      failures.push([r.status(), new URL(r.url()).pathname].join(" "));
  });
  const capture = async (name, width, height) => {
    stage = name;
    if (width) await page.setViewportSize({ width, height });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(200);
    const delta = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(delta <= 1, "Horizontal page overflow");
    if (directory) await page.screenshot({ path: join(directory, name + ".png"), animations: "disabled" });
  };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const text = (name) => page.getByText(name, { exact: true });
  const label = (name) => page.getByLabel(name, { exact: true });
  const row = (i) => page.locator("#outbox-row-" + campaign + "-d" + i);
  const ready = page.waitForResponse((r) => r.url().includes("/api/sales/stream") && r.status() === 200);
  await page.goto(origin + "/outbox", { waitUntil: "domcontentloaded" });
  await ready;
  await row(1).waitFor();
  for (const width of [320, 390, 560, 745, 768, 884, 1000, 1170, 1270, 1300, 1360, 1440]) {
    await page.setViewportSize({ width, height: 890 });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
    const layout = await page.evaluate(() => {
      const rect = (label) => document.querySelector('[aria-label="' + label + '"]').getBoundingClientRect();
      const input = rect("Search recipients, companies and subjects");
      const refresh = rect("Refresh outbox");
      const views = document.querySelector('[aria-label="Outbox views"]');
      const buttons = [...views.querySelectorAll("button")];
      return {
        overflow: document.documentElement.scrollWidth - innerWidth,
        delta: Math.abs(refresh.y - input.y),
        clipped: buttons.some((node) => node.scrollWidth > node.clientWidth + 1),
        count: buttons.length,
      };
    });
    assert.equal(layout.count, 9);
    assert.ok(
      layout.overflow <= 1 && !layout.clipped && layout.delta < 4,
      "Check the outbox toolbar at " + width + "px " + JSON.stringify(layout),
    );
  }
  await capture("Outbox", 1360, 920);
  await page.getByRole("switch", { name: "Autopilot", exact: true }).click();
  const waitingSwitch = page.getByRole("checkbox", { name: /Include eligible sequence drafts/ });
  await waitingSwitch.waitFor();
  assert.ok(!(await waitingSwitch.isChecked()));
  assert.ok(await button("Turn on autopilot").isDisabled());
  await capture("Outbox-delegate", 390, 844);
  await waitingSwitch.check({ force: true });
  await label(/Type autopilot to confirm/).fill("autopilot");
  assert.ok(await button("Turn on autopilot").isEnabled());
  await button("Keep it off").click();
  await page.setViewportSize({ width: 1360, height: 920 });
  await row(1).click();
  await button("Edit").waitFor();
  await text("Schedule for the Denver opening").last().waitFor();
  await capture("Outbox-review", 1270, 950);
  await button("Edit").click();
  const input = label("Subject");
  await input.fill("Review the opening date");
  stage = "Receive an edit without replacing the reviewer";
  process.send("draft-edited");
  await button("Discard edits and reload").waitFor();
  assert.equal(await input.inputValue(), "Review the opening date");
  const stale = page.waitForResponse(
    (r) => r.request().method() === "PATCH" && r.url().endsWith(campaign + "-d1"),
  );
  await button("Save").click();
  assert.equal((await stale).status(), 409);
  await page.getByText(/The draft, source, recipient or sending settings changed/).waitFor();
  await capture("Outbox-conflict");
  await button("Discard edits and reload").click();
  await page.getByText("Denver opening dates", { exact: true }).first().waitFor();
  await row(1).click();
  await button("Edit").click();
  await label("Subject").fill("Final opening date");
  await button("Save").click();
  await text("Final opening date").first().waitFor();
  await row(1).click();
  await page.getByText("You · Edited", { exact: true }).waitFor();
  await row(1).click();
  await button("Review batch (3)").click();
  await text("Review this batch").waitFor();
  await page.getByRole("dialog").locator("summary").first().click();
  await label("Select buyer2@factory.test").check({ force: true });
  await capture("Outbox-batch");
  await capture("Outbox-batch-320", 320, 760);
  await page.setViewportSize({ width: 1270, height: 925 });
  await button("Approve selected (1)").click();
  await page
    .getByText(/Approved 1 email/)
    .first()
    .waitFor();
  await button("Scheduled").click();
  await row(2).click();
  await button("Pull back").waitFor();
  await capture("Outbox-scheduled");
  await button("Pull back").click();
  await text("No messages here").first().waitFor();
  await button("Check delivery").click();
  await row(5).click();
  await button("Close as unsent").click();
  assert.ok(await button("Confirm unsent").isDisabled());
  await capture("Outbox-check", 390, 844);
  await page
    .getByRole("checkbox", { name: /I verified that this message was not sent/ })
    .check({ force: true });
  await button("Confirm unsent").click();
  await row(5).waitFor({ state: "detached" });
  await button("Closed").click();
  await row(5).click();
  await text("You · Verified unsent").waitFor();
  await capture("Outbox-closed", 390, 844);
  await button("Open").click();
  await row(1).waitFor();
  const search = label("Search recipients, companies and subjects");
  await search.fill("Harbor Works");
  await button("Search messages").click();
  await row(3).waitFor();
  await row(1).waitFor({ state: "detached" });
  await capture("Outbox-filter", 320, 760);
  await button("Clear").click();
  await row(1).waitFor();
  await text("Final opening date").first().waitFor();
  assert.equal(await button("Load changes").count(), 0);
  await button("Controls").click();
  await button("Less").waitFor();
  await capture("Outbox-controls-320", 320, 760);
  await button("Less").click();
  await row(1).click();
  await button("Edit").waitFor();
  await capture("Outbox-320", 320, 760);
  await button("Open in Gmail").click();
  await text("Sending is paused. Resume sending before reserving a message.").waitFor();
  assert.ok(await button("Reserve message").isDisabled());
  assert.equal(await page.locator('a[href*="mail.google.com"]').count(), 0);
  await capture("Outbox-gmail-320", 320, 760);
  await page.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click();
  await page.setViewportSize({ width: 1320, height: 930 });
  if (!(await page.locator("html.dark").count())) await button("Toggle theme").click();
  await page.locator("html.dark").waitFor();
  await capture("Outbox-dark");
  // A streamed navigation can contain an inert copy until hydration.
  // Validate the mounted review with the same live subscription as the list.
  const focused = page.waitForResponse((r) => r.url().includes("/api/sales/stream") && r.status() === 200);
  await page.goto(origin + "/outbox?focus=" + campaign + "-d7", { waitUntil: "domcontentloaded" });
  await focused;
  await row(7).waitFor();
  assert.equal(await row(7).count(), 1);
  assert.equal(await row(7).getAttribute("aria-expanded"), "true");
  await page.getByText("From", { exact: true }).last().waitFor();
  assert.equal(await row(1).count(), 0);
  await capture("Outbox-focus");
  await page.goto(origin + "/sales?view=operations", { waitUntil: "domcontentloaded" });
  const queues = page.getByRole("table", { name: "Mail queues" });
  const history = queues.getByRole("row").filter({ hasText: "CRM updates" });
  await history.waitFor();
  assert.equal(await history.locator('[data-label="Due"]').textContent(), "1");
  assert.equal(await history.locator('[data-label="Late"]').textContent(), "1");
  for (const width of [1320, 992, 884, 790, 768, 693, 549, 390, 320]) {
    await page.setViewportSize({ width, height: width < 600 ? 810 : 930 });
    const title = page.getByRole("heading", { name: "Mail queues", exact: true });
    const visible = await title.evaluate(async (el) => {
      // The header only sticks on some layouts. Inspect the visible box
      // after the shell has reacted to the new viewport.
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      await frame();
      el.scrollIntoView({ block: "start", behavior: "instant" });
      await frame();
      const r = el.getBoundingClientRect();
      return (
        r.height > 0 &&
        r.width > 0 &&
        r.top >= 0 &&
        r.bottom <= innerHeight &&
        [r.left + 2, r.right - 2].every((x) =>
          [r.top + 2, r.bottom - 2].every((y) => el.contains(document.elementFromPoint(x, y))),
        )
      );
    });
    assert.ok(visible, "Queue heading is hidden at " + width);
    const bounds = await queues.evaluate((table) => ({
      frame: table.parentElement.scrollWidth - table.parentElement.clientWidth,
      page: document.documentElement.scrollWidth - window.innerWidth,
    }));
    assert.ok(bounds.frame < 2 && bounds.page < 2, "Mail queue overflow at " + width);
    if ([1320, 884, 320].includes(width)) await capture("Mail-queues-" + width);
  }
  await history.getByRole("link", { name: "CRM updates" }).click();
  await page.waitForURL((url) => url.pathname === "/outbox" && url.searchParams.get("view") === "history");
  await row(7).waitFor();
  stage = "Prepare isolated campaign";
  const message = new Promise((resolve) => process.once("message", resolve));
  process.send("add-campaign");
  const { copyCampaign } = await message;
  assert.ok(copyCampaign);
  const goToCampaign = async () => {
    await page.goto(origin + "/campaigns/" + copyCampaign, { waitUntil: "domcontentloaded" });
    await text("Source matched").waitFor();
  };
  const visitDraft = (subject) => page.getByRole("link", { name: new RegExp(subject) }).click();
  await page.setViewportSize({ width: 1280, height: 920 });
  await goToCampaign();
  await text("Needs evidence").waitFor();
  await text("No claims flagged").waitFor();
  await capture("Campaign-dark");
  if (await page.locator("html.dark").count()) await button("Toggle theme").click();
  await page.locator("html.dark").waitFor({ state: "detached" });
  await capture("Campaign-review");
  await capture("Campaign-review-390", 390, 880);
  await capture("Campaign-review-320", 320, 856);
  await visitDraft("Pilot timing in Austin");
  await text("Edit the claim or publish the exact statement in Sales knowledge.").waitFor();
  assert.ok(await button("Approve").isDisabled());
  // Sequence drafts use the normal reservation path. A manual Gmail handoff is never offered.
  assert.equal(await button("Open in Gmail").count(), 0);
  assert.equal(await page.locator("mark").filter({ hasText: "38%" }).count(), 1);
  await capture("Campaign-hold-320");
  await button("Approve").scrollIntoViewIfNeeded();
  await capture("Campaign-evidence-320");
  await capture("Campaign-hold", 1280, 910);
  await goToCampaign();
  await visitDraft("Pilot results in Denver");
  const source = page.getByRole("link", { name: "research.example.test" });
  await source.waitFor();
  assert.equal(await source.getAttribute("href"), "https://research.example.test/pilot");
  assert.ok(await button("Approve").isEnabled());
  await capture("Campaign-source");
  await page.goto(origin + "/outbox", { waitUntil: "domcontentloaded" });
  await search.fill("Pilot");
  await button("Search messages").click();
  await button("Review batch (3)").click();
  await text("Review this batch").waitFor();
  await label("Select this page").check({ force: true });
  assert.ok(await label("Select buyer2@factory.test").isDisabled());
  assert.ok(!(await label("Select buyer2@factory.test").isChecked()));
  await button("Approve selected (2)").waitFor();
  await capture("Campaign-batch");
  await page.keyboard.press("Escape");
  await goToCampaign();
  await button("Edit").click();
  stage = "Change the campaign brief";
  await page
    .getByRole("textbox", { name: "Brief for the writer" })
    .fill("Confirm the region and ask whether a rollout workshop would help.");
  await capture("Campaign-edit");
  const saved = page.waitForResponse(
    (r) => r.request().method() === "PATCH" && r.url().endsWith(copyCampaign),
  );
  await button("Save").click();
  assert.equal((await saved).status(), 200);
  await text("Revision 2").waitFor();
  await page.locator("summary").filter({ hasText: "Campaign history" }).click();
  await text("3 drafts held for review").waitFor();
  await text("Held").first().waitFor();
  assert.equal(await text("Held").count(), 3);
  await capture("Campaign-history");
  await capture("Campaign-history-390", 390, 908);
  console.log("LAB campaign-browser", JSON.stringify({ flagged: 1, batch: 2, held: 3 }));
  assert.deepEqual(failures, []);
  console.log("LAB outbox-browser", JSON.stringify({ scope: true, batch: 1, stale: 409, errors: 0 }));
} catch (error) {
  if (directory && page)
    await page.screenshot({ path: join(directory, "Outbox-failure.png") }).catch(() => {});
  console.error(
    "Browser failure",
    stage,
    error.name,
    String(error.message).split("\n")[0].slice(0, 114),
    String(error.stack)
      .split("\n")
      .find((s) => s.includes("review-browser.mjs"))
      ?.trim()
      .slice(-88),
    failures.slice(0, 3),
  );
  process.exitCode = 1;
} finally {
  await browser.close();
}
