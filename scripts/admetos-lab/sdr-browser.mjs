import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

// Signed shell, actual endpoints, fixture database. Submit only a draft
// and close it after checking the handoff to the approval screen.
export async function sdrBrowser(page, origin, capture) {
  const before = page.viewportSize();
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const field = (name) => page.getByLabel(name, { exact: true });
  const heading = (name) => page.getByRole("heading", { name, exact: true });
  const nav = (name) =>
    page.getByRole("navigation", { name: "Setup sections" }).getByRole("button", { name, exact: true });
  const link = (name) => page.getByRole("link", { name, exact: true });
  const marker = await page.locator(".app-shell").getAttribute("data-scalar-view");
  const api = page.context().request;
  assert.ok(marker);
  const headers = { "x-scalar-view": marker, origin };
  const fact = "The calendar supports 25 active teams.";
  const add = await api.patch(origin + "/api/knowledge", {
    headers,
    data: {
      key: randomUUID(),
      action: "publish",
      expectedRevision: 5,
      source: { statement: fact, url: "https://field.example.test/calendar", days: 14 },
    },
  });
  assert.equal(add.status(), 200);
  const endpoint = origin + "/api/ai-sdr";
  const read = page.waitForResponse((r) => r.url() === endpoint && r.request().method() === "GET");
  await page.goto(origin + "/ai-sdr", { waitUntil: "domcontentloaded" });
  const first = await read;
  assert.equal(first.status(), 200);
  assert.equal((await first.json()).items.length, 0);
  await btn("New setup").waitFor();
  await capture("SDR-empty");
  await btn("New setup").click();
  await field("Setup name").fill("Regional operations");
  await field("Industry").fill("Logistics");
  await field("Country code (optional)").fill("US");
  await field("People per company").fill("2");
  await field("Exact job title").fill("Operations director");
  await page.getByText("Enrich verified matches", { exact: true }).click();
  await page.getByRole("combobox", { name: "Repeat", exact: true }).selectOption("weekly");
  await field("Runs").fill("4");
  await page.getByText("$0.02", { exact: true }).waitFor();
  await page.locator("main").evaluate((el) => el.scrollTo(0, 0));
  await capture("SDR-target");
  await nav("Senders").click();
  await field("Daily send target").fill("8");
  await heading("Planning window").waitFor();
  await capture("SDR-senders");
  await nav("Evidence").click();
  await page.getByText(fact, { exact: true }).click();
  const refresh = page.waitForResponse((r) => {
    const url = new URL(r.url());
    return (
      url.pathname === "/api/ai-sdr" &&
      url.searchParams.has("previewSources") &&
      r.request().method() === "GET"
    );
  });
  await btn("Refresh").click();
  const refreshed = await refresh;
  assert.equal(refreshed.status(), 200);
  const sourceId = new URL(refreshed.url()).searchParams.get("previewSources");
  assert.ok((await refreshed.json()).sources.some((s) => s.id === sourceId && s.statement === fact));
  await capture("SDR-evidence");
  await nav("Review").click();
  await heading("Operational checks").waitFor();
  await btn("Create setup").click();
  await heading("Regional operations").waitFor();
  const id = new URL(page.url()).searchParams.get("id");
  assert.ok(id);
  const current = await (await api.get(endpoint + "?id=" + id, { headers })).json();
  assert.equal(current.items[0].config.reviewRequired, true);
  assert.equal(current.items[0].config.enrich, true);
  assert.equal(current.items[0].config.sourceIds.length, 1);
  assert.equal(current.items[0].config.dailySendLimit, 8);
  await field("Runs").fill("5");
  await btn("Save changes").click();
  await page.getByText("Saved. Revision 2.", { exact: true }).waitFor();
  await nav("Review").click();
  await btn("Toggle theme").click();
  await page.locator("html:not(.dark)").waitFor();
  await capture("SDR-review-light");
  await page.setViewportSize({ width: 320, height: 740 });
  await capture("SDR-review-phone");
  const checks = page
    .locator("section")
    .filter({ has: heading("Operational checks") })
    .last()
    .locator("dl dd");
  assert.equal(await checks.count(), 10);
  assert.ok(
    await checks.evaluateAll((nodes) =>
      nodes.every((n) => n.getBoundingClientRect().height <= parseFloat(getComputedStyle(n).lineHeight) + 1),
    ),
  );
  await heading("Operational checks").evaluate((n) => n.scrollIntoView({ block: "start" }));
  await capture("SDR-checks-320");
  await btn("Submit research for review").click();
  await link("Open research plan").waitFor();
  await capture("SDR-submitted-phone");
  await page.setViewportSize(before);
  await page.getByText("Review snapshot", { exact: true }).first().click();
  await capture("SDR-snapshot");
  await link("Open research plan").click();
  await btn("Close plan").waitFor();
  await link("Review AI SDR setup, revision 3").waitFor();
  await capture("SDR-plan");
  await btn("Close plan").click();
  await btn("Confirm close").click();
  await page.waitForFunction(() => !document.body.textContent.includes("Confirm close"));
  await page.goto(origin + "/ai-sdr", { waitUntil: "domcontentloaded" });
  await btn("New setup").click();
  await field("Setup name").fill("Customer research");
  await page.getByRole("combobox", { name: "Find companies by", exact: true }).selectOption("domain");
  await field("Company domain").fill("acme.test");
  await btn("Create setup").click();
  await heading("Customer research").waitFor();
  await link("All setups").click();
  await page.getByText("Compare Regional operations", { exact: true }).click();
  await page.getByText("Compare Customer research", { exact: true }).click();
  await btn("Compare capacity (2)").click();
  await page.getByText("0 of 13 planned sends available", { exact: true }).waitFor();
  await capture("SDR-compare");
  await btn("Toggle theme").click();
  await page.locator("html.dark").waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await capture("SDR-capacity-mobile");
  await link("Customer research").click();
  await btn("Archive setup").click();
  await btn("Confirm archive").click();
  await btn("Restore setup").waitFor();
  await link("All setups").click();
  await btn("Archived").click();
  await link("Customer research").click();
  await btn("Restore setup").click();
  await btn("Archive setup").waitFor();
  await page.setViewportSize(before);
}
