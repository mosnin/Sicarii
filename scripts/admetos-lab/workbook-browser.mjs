import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// Only the disposable, signed CRM and catalog in this lab are reachable.
// All submitted rows use exact CRM IDs. No paid action is run by this flow.
export async function checkBooks({ page, origin, capture, member = false }) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const text = (v) => page.getByText(v, { exact: true });
  const dialog = page.getByRole("dialog");
  const action = (name) => dialog.getByRole("button", { name, exact: true });
  const link = (name) => page.getByRole("link", { name, exact: true });
  const desktop = () => page.setViewportSize({ width: 1104, height: 690 });
  const close = async () => {
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
  };
  async function choose(label, name) {
    const target = dialog.getByText(label, { exact: true }).locator("..").getByRole("combobox");
    await target.click();
    await page.getByRole("option", { name, exact: true }).click();
  }
  await desktop();
  const desk = origin + "/crm/research";
  if (member) {
    await page.goto(desk, { waitUntil: "domcontentloaded" });
    await page
      .getByRole("link", { name: /Weighted value/ })
      .first()
      .click();
    await button("Choose records").waitFor();
    assert.equal(await button("Edit workbook").count(), 0);
    assert.equal(await button("Review updates").count(), 0);
    await button("More").click();
    assert.equal(await button("Archive").count(), 0);
    await button("Run history").click();
    await action("Inspect run").first().waitFor();
    await capture("Workbook-member");
    await close();
    await page.setViewportSize({ width: 320, height: 740 });
    return;
  }
  await page.goto(origin + "/crm/views", { waitUntil: "domcontentloaded" });
  const grid = page.getByRole("grid", { name: "Contact records" });
  const pilots = grid.locator("tbody tr[data-key]").filter({ hasText: "Pilot " });
  await pilots.nth(1).waitFor();
  const selected = [];
  for (let i = 0; i < 2; i++) {
    selected.push(await pilots.nth(i).getAttribute("data-key"));
    await pilots.nth(i).locator('[data-slot="checkbox"]').click();
  }
  await link("Use in workbook").click();
  await text("2 selected records").waitFor();
  await capture("Workbook-library");
  await button("Use Weighted value").click();
  await action("Edit Expected value").waitFor();
  await choose("Who can use this", "Workspace");
  await capture("Workbook-editor");
  await action("Edit Expected value").click();
  await dialog.getByText("Column source", { exact: true }).waitFor();
  await capture("Workbook-formula");
  await choose("Propose changes to", "Contract ceiling (Number)");
  await action("Update column").click();
  await action("Create workbook").click();
  await button("Change records").waitFor();
  const table = page.getByRole("table", { name: /Weighted value/ });
  const lines = table.locator("tbody tr");
  const amounts = page.getByLabel(/^Amount for /);
  const probabilities = page.getByLabel(/^Probability for /);
  await amounts.nth(1).waitFor();
  await amounts.first().fill("104.04");
  await probabilities.first().fill("0.25");
  await amounts.last().fill("33");
  await probabilities.last().fill("25");
  await button("Calculate").click();
  await table.getByText("Use a probability from 0 to 1").waitFor();
  assert.equal(await button("Review updates").count(), 0);
  await capture("Workbook-invalid");
  await probabilities.last().fill("0.25");
  await button("Calculate").click();
  await text("26.01").waitFor();
  await text("8.25").waitFor();
  await capture("Workbook-preview");
  const sort = button("Sort by Expected value");
  await sort.click();
  await lines.first().getByText("8.25").waitFor();
  const resize = table.getByRole("separator", { name: "Resize Expected value" });
  const width = Number(await resize.getAttribute("aria-valuenow"));
  await resize.press("ArrowRight");
  assert.equal(Number(await resize.getAttribute("aria-valuenow")), width + 8);
  const first = lines.first().locator("td").first();
  await first.focus();
  await page.keyboard.press("End");
  assert.equal(await page.evaluate(() => document.activeElement.cellIndex), 3);
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.evaluate(() => document.activeElement.parentElement.sectionRowIndex), 1);
  const exported = page.waitForEvent("download");
  await button("Export visible rows").click();
  const file = await exported;
  const csv = await readFile(await file.path(), "utf8");
  assert.ok(csv.includes(selected[0]) && csv.includes("26.01"));
  assert.ok(csv.indexOf(selected[1]) < csv.indexOf(selected[0]));
  await file.delete();
  await button("Record run").click();
  await action("Record run").click();
  await button("View run").click();
  await text("Load run records").waitFor();
  await capture("Workbook-history");
  await close();
  await button("Review updates").click();
  await text("To 26.01").waitFor();
  assert.equal(await action("Apply 2 changes").isDisabled(), true);
  await text("I reviewed the records and the proposed changes.").click();
  await capture("Workbook-apply");
  await action("Apply 2 changes").click();
  await page.getByText("2 values updated.").waitFor();
  await button("Import inputs").click();
  await dialog.locator("input[type=file]").setInputFiles({
    name: "workbook.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("id,amount,probability\n" + selected[0] + ",1,0.25\n" + selected[1] + ",2,0.5\n"),
  });
  await action("Use file inputs").waitFor();
  await capture("Workbook-file");
  await action("Use file inputs").click();
  await button("Calculate").click();
  await table.getByText("0.25", { exact: true }).waitFor();
  await button("Display").click();
  await page.locator("#show-amount-name").click();
  assert.equal(await amounts.count(), 0);
  await button("Display").click();
  const dark = await page.locator("html.dark").count();
  if (!dark) await button("Toggle theme").click();
  await page.locator("html.dark").waitFor();
  await capture("Workbook-dark");
  for (const width of [1440, 1104, 961, 959, 769, 767, 641, 639, 390, 320]) {
    await page.setViewportSize({ width, height: width < 768 ? 820 : 780 });
    await page.waitForFunction(() => {
      const table = document.querySelector("table[data-stacked]");
      const container = table?.closest("section");
      return container && table.dataset.stacked === String(container.clientWidth <= 640);
    });
    if ((await table.getAttribute("data-stacked")) === "true") {
      assert.equal(
        await table.evaluate((t) => t.parentElement.scrollWidth <= t.parentElement.clientWidth + 1),
        true,
      );
    }
    await capture("Workbook-" + width);
  }
  await lines.first().locator("td").first().getByRole("button").click();
  await action("Remove from calculation").waitFor();
  await capture("Workbook-detail-small");
  await close();
  await desktop();
  if (!dark) {
    await button("Toggle theme").click();
    await page.locator("html:not(.dark)").waitFor();
  }
  await button("More").click();
  await button("Revisions").click();
  await action("Revision 1").click();
  await action("All revisions").waitFor();
  await capture("Workbook-version");
  await close();
  await button("Change records").click();
  await action("Clear selection").click();
  await action("Remove all rows").click();
  await button("Choose records").waitFor();
  await button("Edit workbook").click();
  await action("Add column").click();
  await dialog.getByLabel("Column name", { exact: true }).fill("Reserve");
  await action("Add to workbook").click();
  await action("Save revision").click();
  await text("Workspace · Revision 2").waitFor();
  await text("Reserve").waitFor();
  await capture("Workbook-revised");
  await button("More").click();
  await button("Revisions").click();
  await action("Revision 1").click();
  await action("Use this revision").click();
  await action("Save revision").click();
  await text("Workspace · Revision 3").waitFor();
  assert.equal(await text("Reserve").count(), 0);
  await button("More").click();
  await button("Archive").click();
  await action("Archive workbook").click();
  await text("Workspace · Revision 4 · Archived").waitFor();
  assert.equal(await button("Choose records").count(), 0);
  await capture("Workbook-archived");
  await button("More").click();
  await button("Restore").click();
  await action("Restore workbook").click();
  await text("Workspace · Revision 5").waitFor();
  await button("Choose records").waitFor();
  await link("Workbooks").click();
  await button("Use Contact verification").click();
  await choose("Who can use this", "Workspace");
  await dialog.getByLabel("Lookup limit for this revision (USD)").fill("0.002");
  await action("Create workbook").click();
  await button("Choose records").click();
  await dialog.getByLabel("Search records", { exact: true }).fill("pilot01@vela.test");
  await action("Search").click();
  await dialog.getByText("Pilot Bell", { exact: true }).waitFor();
  await dialog.getByText("Pilot Bell", { exact: true }).click();
  await dialog.getByLabel("Search records", { exact: true }).fill("pilot02@kestrel.test");
  await action("Search").click();
  await dialog.getByText("Pilot 02", { exact: true }).click();
  await action("Use 2 records").waitFor();
  await capture("Workbook-selection");
  await action("Use 2 records").click();
  await button("Find evidence").click();
  await text("No additional matching receipts found.").waitFor();
  await button("Plan lookups").click();
  await choose("Sales project", "Research pilot");
  await dialog.getByLabel("Limit per lookup (USD)").fill("0.001");
  await action("Review plan").click();
  await text("Maximum $0.001").waitFor();
  await dialog.getByText("Verify the record identity", { exact: true }).waitFor();
  await action("Queue 1 lookup").waitFor();
  await dialog.getByText(/allowance covers 0 of 1/).waitFor();
  await capture("Workbook-cost");
  await action("Edit plan").click();
  await dialog.getByLabel("Limit per lookup (USD)").fill("0.0005");
  await action("Review plan").click();
  await text("Maximum $0.0005").waitFor();
  await dialog.getByText(/fit the current agent allowance/).waitFor();
  await capture("Workbook-affordable");
  await page.keyboard.press("Escape");
  if (await action("Discard").isVisible()) await action("Discard").click();
  await dialog.waitFor({ state: "hidden" });
  await page.goto(desk, { waitUntil: "domcontentloaded" });
  await button("New workbook").waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await capture("Workbook-library-small");
}
