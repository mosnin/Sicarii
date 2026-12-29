import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

// Real session and isolated PostgreSQL. Check live conflict handling with a
// second edit, then verify that a withdrawn claim disappears from the writer.
export async function knowledgeBrowser(page, origin, capture) {
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const box = (name) => page.getByRole("textbox", { name, exact: true });
  const route = origin + "/api/knowledge";
  const before = page.viewportSize();
  const view = page.waitForResponse((r) => r.url() === route && r.request().method() === "GET");
  await page.goto(origin + "/knowledge", { waitUntil: "domcontentloaded" });
  const first = await view;
  assert.equal(first.status(), 200);
  assert.ok(first.headers()["cache-control"].includes("no-store"));
  const marker = first.request().headers()["x-scalar-view"];
  assert.ok(marker);
  const headers = { "x-scalar-view": marker, origin, "content-type": "application/json" };
  const current = await first.json();
  assert.equal(current.revision, 0);
  const api = page.context().request;
  const denial = await api.patch(route, { headers: { ...headers, "x-scalar-view": "stale" }, data: {} });
  assert.equal(denial.status(), 403);
  const identity = await api.patch(route, { headers, data: { userId: "not-mine" } });
  assert.equal(identity.status(), 400);
  assert.equal((await api.get(route)).status(), 428);
  await btn("Save brief").waitFor();
  await capture("Knowledge-empty");
  await box("What you sell").fill("Scheduling for distributed field teams");
  await box("Who buys it").fill("Regional service managers");
  await box("Problems to explore").fill("Can dispatchers see open work at every site?");
  await box("Writing style").fill("One specific question in plain language");
  await box("Next step").fill("Offer a short review of the dispatch process");
  await box("Claims and language to avoid").fill("No savings guarantees");
  await btn("Save brief").click();
  await page.getByText("Brief saved. Revision 1.", { exact: true }).waitFor();
  const row = await (await api.get(route, { headers })).json();
  const { sources, legacyContext, ...document } = row.document;
  assert.ok(Array.isArray(sources) && typeof legacyContext === "string");
  await box("Who buys it").fill("Heads of field operations");
  const edit = {
    key: randomUUID(),
    action: "save",
    expectedRevision: 1,
    document: { ...document, buyer: "Operations directors", voice: "Keep it concise" },
  };
  const update = await api.patch(route, { headers, data: edit });
  assert.equal(update.status(), 200);
  const retry = await api.patch(route, { headers, data: edit });
  assert.equal((await retry.json()).replayed, true);
  await btn("Refresh").click();
  await btn("Keep my edits").waitFor();
  assert.equal(await btn("Save brief").isDisabled(), true);
  await capture("Knowledge-conflict");
  await btn("Keep my edits").click();
  assert.equal(await box("Writing style").inputValue(), "Keep it concise");
  assert.equal(await box("Who buys it").inputValue(), "Heads of field operations");
  await btn("Save brief").click();
  await page.getByText("Brief saved. Revision 3.", { exact: true }).waitFor();
  await btn("Toggle theme").click();
  await page.locator("html:not(.dark)").waitFor();
  await capture("Knowledge-brief");
  await btn("Evidence").click();
  const fact = "The service calendar supports up to 25 teams on one plan.";
  await box("Statement").fill(fact);
  await box("Source URL").fill("https://field.example.test/calendar");
  await btn("Approve statement").click();
  await btn("Check wording").waitFor();
  await btn("Check wording").click();
  await btn("Compare").click();
  await page.getByText(/^Exact match at/).waitFor();
  await capture("Knowledge-proof");
  await box("Wording to compare").fill(fact.replace("25", "35"));
  await btn("Compare").click();
  await page.getByText(/^No current match at/).waitFor();
  await btn("Toggle theme").click();
  await page.locator("html.dark").waitFor();
  await page.setViewportSize({ width: 320, height: 740 });
  await capture("Knowledge-320");
  await btn("Withdraw").click();
  await btn("Confirm withdrawal").click();
  await page.getByText("No approved statements yet.").waitFor();
  const after = await (await api.get(route, { headers })).json();
  assert.equal(after.document.sources.length, 0);
  assert.equal(after.revision, 5);
  await btn("History").click();
  await page.locator("summary").filter({ hasText: "Revision 3" }).click();
  await capture("Knowledge-history-phone");
  await page.setViewportSize(before);
  await capture("Knowledge-history");
  await page.goto(origin + "/product-context", { waitUntil: "domcontentloaded" });
  await box("Product notes").fill("Unverified background for targeting.");
  await btn("Save notes").click();
  await page.getByText("Notes saved", { exact: true }).waitFor();
  await capture("Knowledge-notes");
  const notes = await (await api.get(route, { headers })).json();
  assert.equal(notes.document.legacyContext, "Unverified background for targeting.");
  assert.equal(notes.revision, 5);
}
