// Uses the same Next application and signed synthetic sessions as browser.mjs.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

export async function checkRecords({ page, origin, capture, member = false }) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const text = (label) => page.getByText(label, { exact: true });
  const dialog = page.getByRole("dialog");
  const panelButton = (name) => dialog.getByRole("button", { name, exact: true });
  const views = page.getByLabel("Saved views", { exact: true });
  const grid = page.getByRole("grid", { name: "Contact records" });
  const rows = grid.locator("tbody tr[data-key]");
  const known = "9007199254740993.019";
  const desktop = () => page.setViewportSize({ width: 1280, height: 850 });
  const phone = () => page.setViewportSize({ width: 320, height: 740 });
  await desktop();
  if (member) {
    await page.goto(origin + "/crm/views", { waitUntil: "domcontentloaded" });
    await rows.first().waitFor();
    assert.equal(await button("Import CSV").count(), 0);
    await views.selectOption({ label: "Quarterly review · Workspace" });
    await text("All contacts · 1 to 1").waitFor();
    await grid.getByText(known).waitFor();
    await button("Fields").click();
    await dialog.getByRole("heading", { name: "Custom fields" }).waitFor();
    assert.equal(await panelButton("New field").count(), 0);
    await capture("Records-member");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await button("Manage view").click();
    await panelButton("Save view").waitFor();
    assert.equal(await panelButton("Remove view").count(), 0);
    assert.equal(await dialog.getByText("Share with workspace").count(), 0);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await phone();
    return;
  }
  await page.goto(origin + "/crm", { waitUntil: "domcontentloaded" });
  await page.getByRole("link", { name: "Views", exact: true }).click();
  await rows.nth(49).waitFor();
  const wasDark = await page.locator("html.dark").count();
  if (wasDark) {
    await button("Toggle theme").click();
    await page.locator("html:not(.dark)").waitFor();
  }
  await capture("Records");
  const divider = grid.getByRole("separator", { name: "Resize Company", exact: true });
  const width = Number(await divider.getAttribute("aria-valuenow"));
  await divider.press("ArrowRight");
  assert.equal(Number(await divider.getAttribute("aria-valuenow")), width + 8);
  await page.getByLabel("Rows per page", { exact: true }).selectOption("25");
  await text("All contacts · 1 to 25").waitFor();
  const firstIds = await rows.evaluateAll((nodes) => nodes.map((n) => n.dataset.key));
  await grid.evaluate((t) => t.parentElement.scrollTo({ top: 120 }));
  await button("Next").click();
  await text("All contacts · 26 to 50").waitFor();
  assert.equal(await grid.evaluate((t) => t.parentElement.scrollTop), 0);
  const secondIds = await rows.evaluateAll((nodes) => nodes.map((n) => n.dataset.key));
  assert.equal(new Set([...firstIds, ...secondIds]).size, 50);
  await button("Previous").click();
  await text("All contacts · 1 to 25").waitFor();
  await page.reload();
  await text("All contacts · 1 to 25").waitFor();
  assert.equal(Number(await divider.getAttribute("aria-valuenow")), width + 8);
  const first = rows.first().locator("td[data-grid]").first();
  await first.focus();
  await page.keyboard.press("End");
  await page.keyboard.press("PageDown");
  assert.ok(
    await grid.evaluate((t) => {
      const el = document.activeElement;
      return el.cellIndex === t.rows[1].cells.length - 1 && el.closest("tr").rowIndex > 1;
    }),
  );
  await page.keyboard.press("Control+Home");
  assert.equal(await first.evaluate((c) => document.activeElement === c), true);
  await button("Fields").click();
  await panelButton("New field").click();
  await dialog.getByLabel("Field label", { exact: true }).fill("Relationship note");
  await dialog
    .getByLabel("Description (optional)", { exact: true })
    .fill("Next conversation with the account owner");
  assert.equal(await dialog.getByLabel("Key", { exact: true }).inputValue(), "relationship_note");
  await capture("Records-new-field");
  await panelButton("Create field").click();
  await text("Field created.").waitFor();
  await button("Sort by Relationship note").waitFor();
  await button("Columns").click();
  await panelButton("Show Contract ceiling").click();
  await dialog.getByLabel("Row spacing").selectOption("comfortable");
  await panelButton("Move Contract ceiling up").click();
  await capture("Records-columns");
  await panelButton("Apply columns").click();
  await button("Sort by Contract ceiling").click();
  await rows.first().getByText(known).waitFor();
  assert.equal(await rows.first().getByText(known).count(), 1);
  const activeId = await rows.first().getAttribute("data-key");
  assert.match(activeId, /^[0-9a-f-]{36}$/);
  await capture("Records-sorted");
  const note = rows.first().getByRole("button", { name: /^Edit Relationship note for / });
  await note.click();
  await dialog.getByLabel("New value").fill("Confirm the renewal date");
  await panelButton("Save value").click();
  await grid.getByText("Confirm the renewal date").waitFor();
  const checks = rows.locator('[data-slot="checkbox"]');
  await checks.nth(0).click();
  await text("1 selected on this page").waitFor();
  await checks.nth(2).click({ modifiers: ["Shift"] });
  await text("3 selected on this page").waitFor();
  await capture("Records-selection");
  await page.getByLabel("Edit selected records").selectOption({ label: "Relationship note" });
  await dialog.getByLabel("New value").fill("Review with the account team");
  await panelButton("Review changes").click();
  await capture("Records-bulk");
  await panelButton("Confirm changes").click();
  await text("3 values saved.").waitFor();
  await grid.getByText("Review with the account team").nth(2).waitFor();
  await note.click();
  await panelButton("Use this value").nth(1).waitFor();
  await capture("Records-history");
  await panelButton("Use this value").nth(1).click();
  await panelButton("Save value").click();
  await grid.getByText("Confirm the renewal date").waitFor();
  await button("Import CSV").click();
  await dialog.locator("input[type=file]").setInputFiles({
    name: "renewals.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "id,relationship_note,relationship_note__revision\n" + activeId + ",Review pricing at renewal,3\n",
    ),
  });
  await panelButton("Preview import").waitFor();
  await capture("Records-import");
  await panelButton("Preview import").click();
  await dialog.getByText("Proposed · Review pricing at renewal").waitFor();
  assert.equal(await panelButton("Apply import").isEnabled(), false);
  await phone();
  await panelButton("Apply import").scrollIntoViewIfNeeded();
  await capture("Records-preview-small");
  await dialog.locator("#import-ack-name").click();
  await panelButton("Apply import").click();
  await grid.getByText("Review pricing at renewal").waitFor();
  await capture("Records-small");
  assert.equal(await grid.evaluate((t) => t.parentElement.scrollLeft), 0);
  assert.equal(await button("Export page").count(), 0);
  await button("Actions").click();
  await button("Export page").waitFor();
  await capture("Records-actions");
  await button("Actions").click();
  await desktop();
  await button("Filters").click();
  await panelButton("Add condition").click();
  await dialog
    .getByRole("combobox", { name: "Field", exact: true })
    .selectOption({ label: "Contract ceiling · contract_ceiling" });
  await dialog.getByRole("combobox", { name: "Operator", exact: true }).selectOption("gt");
  await dialog.getByLabel("Value", { exact: true }).fill("4000");
  await capture("Records-filters");
  await panelButton("Apply filters").click();
  await text("All contacts · 1 to 1").waitFor();
  const download = page.waitForEvent("download");
  await button("Export page").click();
  const file = await download;
  const csv = await readFile(await file.path(), "utf8");
  assert.ok(csv.includes(activeId) && csv.includes(known) && csv.includes("Review pricing at renewal"));
  assert.ok(!csv.includes("Review with the account team"));
  await file.delete();
  await button("Save view").click();
  await dialog.getByLabel("View name", { exact: true }).fill("Quarterly review");
  await dialog.locator("#workspace-view-name").click();
  await capture("Records-save");
  await panelButton("Save view").click();
  await text("Workspace view saved.").waitFor();
  await text("All contacts · 1 to 1").waitFor();
  await grid.getByText(known).waitFor();
  assert.match(page.url(), /view=[a-f0-9-]+$/);
  await button("Fields").click();
  await panelButton("Manage Relationship note").click();
  await dialog.getByLabel("Field label", { exact: true }).fill("Renewal note");
  await panelButton("Save definition").click();
  await button("Review definitions").click();
  await text("Update · Column").waitFor();
  await capture("Records-definitions");
  await panelButton("Use current definitions").click();
  await button("Sort by Renewal note").waitFor();
  await button("Manage view").click();
  await panelButton("Update view").click();
  await grid.getByText("Review pricing at renewal").waitFor();
  await text("Workspace view saved.").waitFor();
  await page.reload();
  await grid.getByText(known).waitFor();
  await capture("Records-saved");
  await button("Toggle theme").click();
  await page.locator("html.dark").waitFor();
  await capture("Records-dark");
  await phone();
  await capture("Records-dark-small");
  await page
    .getByRole("navigation", { name: "Record type" })
    .getByRole("link", { name: "Companies" })
    .click();
  await page.getByRole("grid", { name: "Company records" }).locator("tr[data-key]").first().waitFor();
  await capture("Records-companies");
  if (!wasDark) {
    await desktop();
    await button("Toggle theme").click();
    await page.locator("html:not(.dark)").waitFor();
  }
  await phone();
}
