// Optional browser leg of the disposable lab. The only permitted origin is
// the Next instance the harness just launched. The synthetic session arrives
// over a private pipe, never through process arguments, logs or a cookie file.
import { once } from "node:events";
import { consentPath } from "./connector.mjs";
import { checkRecords } from "./records-browser.mjs";
import { checkBooks } from "./workbook-browser.mjs";
import assert from "node:assert/strict";
import { mkdirSync,writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

const read = async () => {
  const chunks = [];
  for await (const part of process.stdin) chunks.push(part);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
};
const { origin, session, member, card } = await read();
let allowCapture = true;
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
const crmReadTimes = [];
const salesTraffic = new Map();
let crmPeak = 0;
let crmReadTotal = 0;
async function capture(name) {
  assert.ok(allowCapture, "Sensitive operation in progress");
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
  page.setDefaultTimeout(24000);
  page.on("pageerror", (e) => failures.push(e.name));
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path === "/api/sales" && request.method() === "GET") {
      const view = new URL(request.url()).searchParams.get("view");
      const name = /^[a-z_]+$/.test(view ?? "") ? view : "work";
      const item = salesTraffic.get(name) ?? { recent: [], peak: 0, total: 0 };
      const now = Date.now();
      while (item.recent[0] <= now - 60000) item.recent.shift();
      item.recent.push(now);
      item.peak = Math.max(item.recent.length, item.peak);
      item.total++;
      salesTraffic.set(name,item);
    }
    if (!path.startsWith("/api/crm/") || !(
      request.method() === "GET" || /\/(query\/v2|workbooks\/(list|versions|runs|plan|preview))$/.test(path)
    )) return;
    const now = Date.now();
    while (crmReadTimes[0] <= now - 60000) crmReadTimes.shift();
    crmReadTimes.push(now);
    crmPeak = Math.max(crmReadTimes.length, crmPeak);
    crmReadTotal++;
  });
  page.on("response", (r) => {
    const u = new URL(r.url());
    if (u.origin === origin && r.status() >= 400) {
      const view=u.searchParams.get("view");
      failures.push([r.status(),r.request().method(),u.pathname,/^[a-z_]+$/.test(view??"")?view:"",stage].join(" "));
    }
  });
  if (card) {
    // Render the Accounts HTML, font, icon and CSS. Disable unrelated product
    // scripts (feedback, analytics). Exercise the signed link server-side.
    await page.route(origin + "/lab-account-card", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: card.html,
        headers: { "content-security-policy": "script-src 'none'; connect-src 'none'" },
      }),
    );
    if (card.font)
      await page.route(origin + "/assets/geist-latin.woff2", (route) =>
        route.fulfill({ contentType: "font/woff2", body: Buffer.from(card.font, "base64") }),
      );
    await page.route(origin + "/brand-mark-96.png", (route) =>
      route.fulfill({ contentType: "image/png", body: Buffer.from(card.logo, "base64") }),
    );
    for (const [path, css] of Object.entries(card.css))
      await page.route(origin + path, (route) => route.fulfill({ contentType: "text/css", body: css }));
    await page.goto(origin + "/lab-account-card", { waitUntil: "domcontentloaded" });
    const launch = page.getByRole("link", { name: "Open Sales desk", exact: true });
    assert.equal(await launch.getAttribute("href"), card.href);
    await launch.waitFor();
    assert.ok(
      await launch.evaluate(
        (node) =>
          node.hasAttribute("data-primary") && node.getBoundingClientRect().bottom <= window.innerHeight - 85,
      ),
    );
    await capture("Accounts-card");
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(
      await launch.evaluate(
        (node) =>
          node.hasAttribute("data-primary") && node.getBoundingClientRect().bottom <= window.innerHeight - 85,
      ),
    );
    await capture("Accounts-card-mobile");
    await page.setViewportSize({ width: 1280, height: 860 });
  }
  stage="Connector";
  await page.goto(origin + consentPath("x".repeat(43)), { waitUntil: "domcontentloaded" });
  await page.getByRole("button",{name:"Approve",exact:true}).waitFor();
  assert.equal(await page.getByText("chatgpt.com",{exact:true}).count(),2);
  await page.getByRole("radio").last().check();
  await capture("Consent");
  await page.setViewportSize({ width:320, height:760 });
  await capture("Consent-320");
  await page.setViewportSize({ width:1280, height:860 });
  stage="CRM views";
  await checkRecords({page,origin,capture});
  stage="Workbooks";
  await checkBooks({page,origin,capture});
  console.log("LAB crm-refresh", JSON.stringify({reads:crmReadTotal,peakMinute:crmPeak}));
  assert.ok(crmPeak<=120, "The signed operator must fit the CRM read budget");
  assert.deepEqual(failures,[]);
  await page.setViewportSize({ width: 1280, height: 860 });
  stage="Research";
  const button = (name) => page.getByRole("button", { name, exact: true });
  const text = (label) => page.getByText(label, { exact: true });
  const field = (name) => page.locator('[name="' + name + '"]');
  await page.goto(origin + "/sales?view=research", { waitUntil: "domcontentloaded" });
  await button("Enrich person").first().waitFor();
  const picker = page.getByRole("button", { name: /Switch workspace, current workspace/ });
  const displayProof={};
  function addProof(id,value){
    displayProof[id]=value;
  }
  async function budgetRead(){
    const values=await page.locator("dl").filter({hasText:"Workspace remaining"}).locator("dd").allTextContents();
    assert.equal(values.length,5);
    return values.map(value=>{
      assert.match(value,/^\$\d+\.\d{2,6}$/);
      const [whole,fraction]=value.slice(1).split(".");
      return Number(whole)*1000000+Number(fraction.padEnd(6,"0"));
    });
  }
  const before=await budgetRead();
  assert.deepEqual(before,[2300,0,1200,500,2000]);
  addProof("before",before);
  await capture("Research");
  const appText=await page.evaluate(()=>({
    family:getComputedStyle(document.body).fontFamily,
    inter:[...document.fonts].some(face=>face.family.includes("Inter Variable") && face.status==="loaded"),
    remote:performance.getEntriesByType("resource").filter(e=>/fonts\.(googleapis|gstatic)\.com/.test(e.name)).length
  }));
  assert.match(appText.family,/Inter Variable/);
  assert.ok(appText.inter);
  assert.equal(appText.remote,0);
  await page.setViewportSize({ width: 880, height: 760 });
  await picker.click();
  await page.getByRole("link", { name: "Choose a workspace in Admetos" }).waitFor();
  await capture("Workspace-tablet");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1280, height: 860 });
  await button("Enrich person").first().click();
  await button("Review matches").click();
  addProof("review",await page.getByRole("heading",{name:"Previous lookup"}).innerText());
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
  await text("$0.0057").first().waitFor();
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
  const chooseLookup = async (value) =>
    page.getByRole("combobox", { name: "Task", exact: true }).selectOption(value);
  const authorize = async () => {
    await field("ceiling").fill("0.001");
    await button("Authorize lookup").click();
  };
  stage = "company filters";
  await chooseLookup("accounts");
  await field("industry").fill("Robotics");
  await field("country").fill("us");
  await button("More company filters").click();
  await field("min").fill("100");
  await field("max").fill("80");
  await button("Authorize lookup").click();
  await text("The minimum headcount exceeds the maximum.").waitFor();
  await field("min").fill("50");
  await field("max").fill("200");
  const limit = page.getByRole("spinbutton", { name: "Result limit" });
  await limit.fill("3");
  await field("country").focus();
  await capture("Companies-filters");
  await authorize();
  await button("Check domain").waitFor();
  assert.equal(await button("Add to Companies").count(), 0);
  addProof("search",await button("Check domain").innerText());
  await capture("Companies-search");
  await button("Check domain").click();
  assert.equal(await field("domain").inputValue(), "acme.test");
  await authorize();
  addProof("company",await button("Add to Companies").innerText());
  await button("Add to Companies").click();
  await capture("Companies-confirm");
  await button("Confirm and save").click();
  const linkCompany = page.getByRole("link", { name: "View company", exact: true });
  await linkCompany.waitFor();
  const savedCompanyUrl = await linkCompany.getAttribute("href");
  assert.ok(savedCompanyUrl.startsWith("/crm/entity/"));
  await page.setViewportSize({ width: 360, height: 760 });
  await linkCompany.scrollIntoViewIfNeeded();
  await capture("Companies-mobile");
  await page.locator("#match-header").locator("../..").getByRole("button", { name: "Find people", exact: true }).click();
  assert.equal(await field("domain").inputValue(), "acme.test");
  await field("title").fill("Director");
  await authorize();
  await page.getByRole("link", { name: "View contact" }).first().waitFor();
  assert.equal(await page.getByRole("link", { name: "View contact" }).count(), 2);
  await capture("People-mobile");
  await chooseLookup("find");
  await field("domain").fill("acme.test");
  await field("name").fill("Jordan Green");
  await authorize();
  await button("Add to People").waitFor();
  addProof("accepted",await button("Add to People").innerText());
  await capture("Email-find");
  await button("Add to People").click();
  const employer = page.getByRole("switch", { name: "Link to Acme", exact: true });
  await employer.waitFor();
  assert.equal(await employer.getAttribute("aria-checked"), "false");
  assert.equal(await page.getByRole("link", { name: "View company",exact:true }).getAttribute("href"), savedCompanyUrl);
  await employer.click();
  await button("Save and link").waitFor();
  await button("Cancel").click();
  await button("Add to People").click();
  assert.equal(await employer.getAttribute("aria-checked"), "false");
  await employer.click();
  await button("Save and link").scrollIntoViewIfNeeded();
  await capture("People-link-mobile");
  await page.setViewportSize({width:1280, height:860});
  await employer.scrollIntoViewIfNeeded();
  await capture("People-link");
  await button("Save and link").click();
  await page.getByRole("status").filter({hasText:"Contact linked to company. No enrollment or email sent."}).waitFor();
  const personUrl = await page.getByRole("link", {name:"View contact", exact:true}).getAttribute("href");
  assert.match(personUrl,/^\/crm\/[A-Za-z0-9-]+$/);
  await capture("People-linked");
  await page.setViewportSize({width:360,height:760});
  await page
    .locator("#match-header")
    .locator("../..")
    .getByRole("button", { name: "Verify address", exact: true })
    .click();
  assert.equal(await field("email").inputValue(), "jordan@acme.test");
  await authorize();
  await text("Accepts mail").waitFor();
  assert.equal(await button("Add to People").count(), 0);
  addProof("verdict",await text("Accepts mail").innerText());
  await text("$0.00546").first().waitFor();
  const totalsAfter=await budgetRead();
  assert.deepEqual(totalsAfter,[5460,0,2540,500,2000]);
  addProof("after",totalsAfter);
  if(directory)writeFileSync(join(directory,"display-proof.json"),JSON.stringify(displayProof));
  await capture("Email-verdict");
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.locator("#treg-lookup").scrollIntoViewIfNeeded();
  await capture("Email-desktop");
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
  // Next replaces the project view on a query change. Wait for the new
  // counts before opening a control on the replacement view.
  await text("Clear filters").waitFor({state:"hidden"});
  await page.getByRole("link", { name: "All 8", exact: true }).waitFor();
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
  stage = "verified task";
  await page.goto(origin + "/sales?projectId=" + new URL(link).searchParams.get("projectId"), {waitUntil:"domcontentloaded"});
  await button("Add tasks").click();
  await page.getByRole("tab", { name: "Account review", exact: true }).click();
  await page.getByLabel("Research evidence").selectOption("company");
  await field("titles").fill("acme.test");
  await field("maximum").fill("0.001");
  await page.getByText(/Up to .*0\.001 for 1 domain/).waitFor();
  await text("4 tasks for 1 account").waitFor();
  await capture("Task-verified-order");
  await button("Add to project").click();
  const title="acme.test / Check company domain";
  await button(title).first().click();
  await button("Claim this task").click();
  const dialog=page.getByRole("dialog");
  await dialog.getByRole("button",{name:"Run through Admetos"}).click();
  assert.equal(await dialog.locator('option[value=done]').count(),0);
  await button("Authorize up to $0.001").waitFor();
  await capture("Task-verified-prompt");
  await page.setViewportSize({width:360,height:760});
  await button("Authorize up to $0.001").scrollIntoViewIfNeeded();
  await capture("Task-verified-mobile");
  await button("Authorize up to $0.001").click();
  const receiptLink=dialog.getByRole("link",{name:"Review matches",exact:true});
  await receiptLink.waitFor();
  await dialog.getByText("Research verified",{exact:true}).waitFor();
  await dialog.getByText("$0.00072 charged",{exact:true}).waitFor();
  await capture("Task-verified-receipt");
  await receiptLink.click();
  await page.getByRole("heading",{name:"Previous lookup"}).waitFor();
  await page.getByRole("link",{name:"View company",exact:true}).waitFor();
  await text("$0.00618").first().waitFor();
  assert.deepEqual(await budgetRead(),[6180,0,1820,500,2000]);
  await page.setViewportSize({width:1280,height:860});
  await capture("Task-verified-company");
  stage = "operations";
  await page
    .getByRole("navigation", { name: "Sales desk" })
    .getByRole("link", { name: "Operations", exact: true })
    .click();
  const tools = page.getByRole("table", { name: "Tool activity" });
  await tools.waitFor();
  await page.getByRole("table", { name: "Project queues" }).waitFor();
  await page.getByRole("link", { name: "Last 6 hours" }).waitFor();
  await capture("Operations-dark");
  await button("How it’s measured").click();
  await page.getByText(/95% Wilson interval/).waitFor();
  await page.getByRole("combobox", { name: "Sort tools" }).selectOption("total");
  await tools.locator('[aria-sort="descending"]').waitFor();
  assert.equal((await tools.locator('[aria-sort="descending"]').textContent()).trim(), "Calls");
  await capture("Operations-method");
  await page.getByRole("link", { name: "Last hour", exact: true }).click();
  await page.locator('a[aria-current="true"][aria-label="Last hour"]').waitFor();
  await page.setViewportSize({ width: 320, height: 740 });
  await capture("Operations-small");
  await tools.scrollIntoViewIfNeeded();
  await capture("Operations-table");
  const queues = page.getByRole("table", { name: "Project queues" });
  await queues.scrollIntoViewIfNeeded();
  await capture("Operations-queues");
  const mailQueues=page.getByRole("table",{name:"Mail queues"});
  await mailQueues.getByRole("link",{name:"Reply checks"}).waitFor();
  assert.equal(await mailQueues.locator("tbody tr").count(),7);
  await mailQueues.scrollIntoViewIfNeeded();
  await capture("Operations-mail-small");
  const delivery = page.getByRole("region", { name: "Delivery and access" });
  await delivery.scrollIntoViewIfNeeded();
  await capture("Operations-delivery");
  await queues
    .getByRole("link", { name: /Review held tasks in/ })
    .first()
    .click();
  await page.waitForURL((url) => url.pathname === "/sales" && url.searchParams.get("state") === "held");
  await page.getByRole("navigation", { name: "Filter tasks" }).waitFor();
  await capture("Operations-hold");
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(origin + "/settings?tab=agent", { waitUntil: "domcontentloaded" });
  stage="Connected apps";
  const panel=page.locator("#connected-apps");
  const apps=panel.getByRole("listitem");
  const ownGrant=apps.filter({has:page.getByText("You",{exact:true})});
  const memberGrant=apps.filter({hasNot:page.getByText("You",{exact:true})});
  await apps.nth(1).waitFor();
  assert.equal(await apps.count(),2);
  assert.equal(await memberGrant.count(),1);
  assert.equal(await ownGrant.count(),1);
  await memberGrant.getByText("Permissions and expiry").click();
  await panel.evaluate(node=>node.scrollIntoView({block:"center"}));
  await capture("Connections");
  await page.setViewportSize({width:320,height:740});
  await panel.evaluate(node=>node.scrollIntoView({block:"center"}));
  await capture("Connections-320");
  const removeApp=async(row,cancel=false)=>{
    await row.getByRole("button",{name:"Disconnect ChatGPT"}).click();
    const dialog=page.getByRole("dialog",{name:"Disconnect app?"});
    await dialog.waitFor();
    assert.ok((await dialog.innerText()).includes("approved ChatGPT"));
    assert.ok((await dialog.innerText()).includes("reference "));
    if(cancel)await capture("Disconnect-320");
    await dialog.getByRole("button",{name:cancel?"Cancel":"Disconnect",exact:true}).click();
    await dialog.waitFor({state:"hidden"});
    if(!cancel) await panel.getByText("ChatGPT disconnected.",{exact:true}).waitFor();
  };
  await removeApp(memberGrant,true);
  assert.equal(await apps.count(),2);
  await removeApp(memberGrant);
  await ownGrant.waitFor();
  assert.equal(await apps.count(),1);
  await panel.getByRole("button",{name:"Personal",exact:true}).click();
  await ownGrant.waitFor();
  await removeApp(ownGrant);
  await panel.getByText("No personal apps connected.").waitFor();
  await panel.getByRole("button",{name:"Workspace",exact:true}).click();
  await ownGrant.waitFor();
  await page.setViewportSize({width:1280,height:860});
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
  const summary = audit.getByText("Trace", { exact: true }).first();
  await summary.click();
  await button("Copy trace ID").waitFor();
  await capture("Audit-trace");
  await summary.click();
  const requestChecks = [];
  page.on("request", (req) => {
    const path = new URL(req.url()).pathname;
    if (/^\/api\/(keys|settings|agent-access)(\/|$)/.test(path))
      requestChecks.push({ path, scoped: Boolean(req.headers()["x-scalar-view"]) });
  });
  await page.setViewportSize({ width: 320, height: 740 });
  const keyName = page.getByRole("textbox", { name: "Key name" });
  await keyName.scrollIntoViewIfNeeded();
  await capture("Keys-small");
  const access = page.getByRole("combobox", { name: "Access", exact: true });
  const expiry = page.getByRole("combobox", { name: "Expires in", exact: true });
  assert.equal(await access.inputValue(), "observer");
  assert.equal(await expiry.inputValue(), "30");
  await keyName.fill("Lab research");
  await expiry.selectOption("7");
  await access.selectOption("worker");
  assert.ok(await button("Create key").isDisabled());
  const searchProject = page.getByRole("combobox", { name: "Project", exact: true });
  await searchProject.fill("Account val");
  const projectOption = page.getByRole("option", { name: /Account validation/ });
  await projectOption.waitFor();
  await capture("Keys-choose-project");
  await projectOption.click();
  await button("Change project").waitFor();
  assert.ok(await button("Create key").isEnabled());
  await capture("Keys-project");
  await button("Change project").click();
  assert.ok(await button("Create key").isDisabled());
  await searchProject.fill("Account validation");
  await projectOption.waitFor();
  await searchProject.press("ArrowDown");
  await searchProject.press("Enter");
  await button("Change project").waitFor();
  await button("Create key").waitFor();
  // Exercise both browser clipboard paths locally without ever writing a
  // secret to the system clipboard or including one in a screenshot.
  allowCapture = false;
  stage = "key creation";
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async () => {
          throw new Error("Denied");
        },
      },
      configurable: true,
    }),
  );
  await button("Create key").click();
  await button("Copy key").click();
  await text("Clipboard unavailable. Select the text and copy it manually.").waitFor();
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async () => {} },
      configurable: true,
    }),
  );
  await button("Copy key").click();
  await text("Copied").waitFor();
  await button("Done").click();
  await button("Copy key").waitFor({ state: "detached" });
  await page.getByText(/^Work on one project · Account validation · /).waitFor();
  assert.equal(await access.inputValue(), "observer");
  assert.equal(await expiry.inputValue(), "30");
  await text("Key created. The secret is hidden.").waitFor();
  allowCapture = true;
  await capture("Keys-created");
  await button("Change color for Lab research").click();
  const palette = page.getByRole("radio");
  await palette.nth(1).waitFor();
  const alternative = await palette.evaluateAll((inputs) => inputs.findIndex((input) => !input.checked));
  await page.getByRole("radiogroup").locator("label").nth(alternative).click();
  await text("Updated the color for Lab research.").waitFor();
  assert.ok(await palette.nth(alternative).isChecked());
  await capture("Keys-palette");
  await page.keyboard.press("Escape");
  await button("Refresh keys").click();
  await button("Change color for Lab research").click();
  await palette.nth(alternative).waitFor();
  assert.ok(await palette.nth(alternative).isChecked());
  await page.keyboard.press("Escape");
  await button("Revoke Lab research").click();
  await button("Revoke key").waitFor();
  await capture("Keys-confirm");
  await button("Cancel").click();
  await button("Revoke Lab research").click();
  await button("Revoke key").click();
  await button("Show revoked (1)").click();
  await text("Revoked").waitFor();
  await text("No active keys").waitFor();
  await capture("Keys-history");

  // No provider requests leave the lab. Only a synthetic key is persisted.
  await page.goto(origin + "/settings?tab=connections", { waitUntil: "domcontentloaded" });
  const voice = page.getByRole("switch", { name: "Voice-native CRM" });
  await voice.waitFor();
  assert.equal(await voice.isEnabled(), false);
  await capture("Connections-small");
  const workspaceChecks=page.getByRole("heading",{name:"Workspace checks",exact:true});
  await workspaceChecks.waitFor();
  const count=createRequire(import.meta.url)("../../public/.well-known/admetos-app.json").events.subscribes.length;
  await text("Readable local keys for "+count+" of "+count+" event types.").waitFor();
  const live=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/settings/events");
  await button("Check Events").click();
  const check=await live;
  assert.equal(check.status(),200);
  assert.ok(check.headers()["cache-control"].includes("no-store"));
  const report=await check.json();
  assert.equal(report.active,count);
  assert.equal(report.unmatched,0);
  assert.equal(report.disabled,0);
  assert.equal(report.paused,0);
  assert.equal(report.repeated,0);
  assert.ok(Object.values(report).every(v=>Number.isInteger(v)));
  await text(count+" of "+count+" event types active").waitFor();
  const activity=page.locator("#workspace-checks summary").filter({hasText:"Activity and permissions"});
  const deployment=page.locator("#workspace-checks summary").filter({hasText:"Deployment settings"});
  await activity.click();
  await page.getByRole("link",{name:"Event intake",exact:true}).waitFor();
  await activity.evaluate(e=>e.scrollIntoView({block:"start"}));
  await capture("Workspace-activity-small");
  await activity.click();
  await deployment.click();
  await text("Deployment isolation").waitFor();
  await deployment.evaluate(e=>e.scrollIntoView({block:"start"}));
  await capture("Workspace-deploy-small");
  await deployment.click();
  await page.locator("#workspace-checks").evaluate(e=>e.scrollIntoView({block:"center"}));
  await capture("Workspace-events-small");
  const {serviceBrowser}=await import("./service-browser.mjs");
  await serviceBrowser(page,origin,capture);
  const snapshot=page.locator("#workspace-checks time");
  const asOf=await snapshot.getAttribute("datetime");
  await button("Refresh checks").click();
  await page.waitForFunction(t=>document.querySelector("#workspace-checks time")?.getAttribute("datetime")!==t,asOf);
  assert.ok(await snapshot.isVisible());
  await page.setViewportSize({width:1280,height:910});
  await activity.click();
  await page.locator("#workspace-checks").evaluate(e=>e.scrollIntoView({block:"start"}));
  await capture("Workspace-activity");
  await button("Toggle theme").click();
  await page.locator("html:not(.dark)").waitFor();
  await capture("Workspace-activity-light");
  await button("Toggle theme").click();
  await page.locator("html.dark").waitFor();
  await activity.click();
  await page.setViewportSize({width:320,height:740});
  stage = "provider activation";
  allowCapture = false;
  await page.getByLabel("AgentPhone API key").fill("test-only-no-service");
  await button("Save AgentPhone key").click();
  await text("AgentPhone key saved.").waitFor();
  await voice.click();
  await button("Show link").click();
  await button("Hide link").waitFor();
  await button("Replace link").click();
  await button("Replace").click();
  await text("Link replaced. Update the inbound webhook in AgentPhone.").waitFor();
  await button("Hide link").click();
  await button("Disconnect AgentPhone").click();
  await button("Disconnect").click();
  await text("AgentPhone disconnected.").waitFor();
  assert.equal(await voice.isEnabled(), false);
  assert.equal(await button("Show link").count(), 0);
  allowCapture = true;
  await page.setViewportSize({ width: 1280, height: 900 });
  await capture("Connections-admin");
  assert.ok(requestChecks.length >= 7 && requestChecks.every((r) => r.scoped), "Unscoped settings request");
  assert.deepEqual(failures, []);
  stage="wallet controls";
  await page.goto(origin+"/settings?tab=wallet",{waitUntil:"domcontentloaded"});
  await text("Scalar charges").waitFor();
  const chargeFilter=name=>page.getByRole("tab",{name,exact:true});
  await chargeFilter("Paid").click();
  const paidWeb=page.getByRole("button",{name:/web search.*Paid/i});
  await paidWeb.waitFor();
  await paidWeb.click();
  await page.getByText(/^led_/).last().waitFor();
  await capture("Wallet-receipt");
  await chargeFilter("Pending").click();
  await text("No matching charges.").waitFor();
  await chargeFilter("Pending").press("Home");
  await page.getByRole("tab",{name:"All",selected:true,exact:true}).waitFor();
  await paidWeb.waitFor();
  await page.setViewportSize({width:320,height:780});
  await capture("Wallet-small");
  await paidWeb.click();
  await text("Ledger receipt").scrollIntoViewIfNeeded();
  await capture("Wallet-small-detail");
  await text("Funding and transfer details").click();
  const instructions=button("Request instructions");
  await instructions.waitFor();
  allowCapture=false;
  await instructions.click();
  await page.getByText(/USDC · base-sepolia · 1,000 Admetos credits/).first().waitFor();
  await page.getByRole("spinbutton",{name:"Scalar credits"}).fill("250");
  assert.equal(await page.getByText(/USDC · base-sepolia/).count(),0);
  await text("Funding and transfer details").click();
  allowCapture=true;
  await page.setViewportSize({width:1280,height:900});
  stage="sound preferences";
  await page.goto(origin + "/settings?tab=general", { waitUntil:"domcontentloaded" });
  const sounds=page.getByRole("switch",{name:"Sounds",exact:true});
  await sounds.waitFor();
  await page.locator('[role="switch"][aria-label="Sounds"][aria-checked="false"]').waitFor();
  await sounds.click();
  await page.waitForFunction(()=>localStorage.getItem("scalar-sounds")==="on");
  stage="mailbox requests";
  await page.goto(origin+"/sales?view=domains",{waitUntil:"domcontentloaded"});
  await button("Review tess@northwind.test").waitFor();
  await button("Request address").click();
  await field("username").fill("partners");
  await field("domain").fill("northwind-sales.test");
  await capture("Domains-request");
  await button("Request address").click();
  const address="partners@northwind-sales.test";
  await button("Get Cloudflare price").click();
  const buy=button("Buy for $8.57");
  await buy.waitFor();
  assert.equal(await buy.isEnabled(),false);
  await capture("Domains-price");
  await text("I approve this one-year charge to Cloudflare.").click();
  await buy.click();
  await button("Check registration").click();
  await button("Use owned domain").click();
  const authorizeMailbox=button("Verify and authorize");
  const ownership=text("I control this domain and authorize this address.");
  assert.equal(await authorizeMailbox.isEnabled(),false);
  await ownership.click();
  await authorizeMailbox.click();
  await text("Priority 10").waitFor();
  await button("Request history").click();
  await text("DNS pending").waitFor();
  await capture("Domains-dns");
  await page.setViewportSize({width:320,height:790});
  await button("Copy MX value 1").scrollIntoViewIfNeeded();
  await capture("Domains-dns-small");
  await page.evaluate(()=>{
    Object.defineProperty(navigator,"clipboard",{value:{writeText:async value=>{window.copiedDns=value;}},configurable:true});
  });
  await page.evaluate(()=>{
    const start=AudioBufferSourceNode.prototype.start;
    window.proofSounds=[];
    AudioBufferSourceNode.prototype.start=function(...args){
      if(this.buffer) window.proofSounds.push({duration:this.buffer.duration,channels:this.buffer.numberOfChannels});
      return start.apply(this,args);
    };
  });
  await button("Copy MX value 1").click();
  assert.equal(await page.evaluate(()=>window.copiedDns),"inbound.mail.example.test");
  assert.equal(await page.evaluate(()=>window.proofSounds.length),0);
  await page.emulateMedia({reducedMotion:"no-preference"});
  await button("Copy MX value 1").evaluate(node=>{node.click(); node.click()});
  await page.waitForFunction(()=>window.proofSounds.length>=1,null,{timeout:4000});
  const cues=await page.evaluate(()=>window.proofSounds);
  assert.equal(cues.length,1);
  assert.equal(cues[0].channels,2);
  assert.ok(cues[0].duration>0 && cues[0].duration<5);
  await page.emulateMedia({reducedMotion:"reduce"});
  console.log("LAB interface",JSON.stringify({inter:appText.inter,remote:appText.remote,stereo:true,cues:cues.length,ms:Math.round(1000*cues[0].duration)}));
  await button("Verify DNS").click();
  await ownership.click();
  await authorizeMailbox.click();
  await button("Withdraw approval").click();
  await text("Approval withdrawn.").waitFor();
  await text("Approval withdrawn").waitFor();
  await button("Verify DNS").click();
  await ownership.click();
  await authorizeMailbox.click();
  await button("Create inbox").click();
  await text("I approve creating this paused inbox.").click();
  await capture("Domains-authorize-small");
  await button("Create paused inbox").click();
  await button("Close "+address).waitFor();
  await text("Connected paused").waitFor();
  await page.setViewportSize({width:1280,height:900});
  await capture("Domains-history");
  const mailboxQueue=page.getByRole("combobox",{name:"Mailbox queue"});
  await mailboxQueue.selectOption("recovery");
  await text("This queue is clear.").waitFor();
  await mailboxQueue.selectOption("");
  await button("Review "+address).waitFor();
  const addressSearch=page.getByLabel("Find an address or domain");
  await addressSearch.fill("tess@northwind.test");
  await addressSearch.press("Enter");
  await button("Close tess@northwind.test").waitFor();
  assert.equal(await button("Review "+address).count(),0);
  await page.getByRole("link",{name:"Open inbox settings"}).click();
  const row=page.getByRole("listitem").filter({hasText:address});
  await row.getByRole("button",{name:"Test",exact:true}).click();
  await text("Address and DNS verified. Sending status stays under your control.").waitFor();
  await row.getByRole("button",{name:"Resume",exact:true}).click();
  await row.getByRole("button",{name:"Pause",exact:true}).waitFor();
  await row.getByRole("button",{name:"Edit",exact:true}).click();
  assert.equal(await row.getByText("Limit to campaigns").count(),0);
  await capture("Domains-inboxes");
  await page.goto(origin+"/settings?tab=connections",{waitUntil:"domcontentloaded"});
  await button("Disconnect AgentMail").click();
  await button("Disconnect").click();
  await text("AgentMail disconnected.").waitFor();
  await page.goto(origin+"/sales?view=domains",{waitUntil:"domcontentloaded"});
  await button("Review "+address).waitFor();
  await text("Paused").first().waitFor();
  assert.equal(await text("Paused").count(),2);
  assert.deepEqual(failures,[]);
  stage="Sales knowledge";
  await page.setViewportSize({width:1280,height:860});
  const {knowledgeBrowser}=await import("./knowledge-browser.mjs");
  await knowledgeBrowser(page,origin,capture);
  stage="Sales development";
  const {sdrBrowser}=await import("./sdr-browser.mjs");
  await sdrBrowser(page,origin,capture);
  stage="Treg plan";
  await page.setViewportSize({width:1280,height:860});
  await page.goto(origin+"/autopilot",{waitUntil:"domcontentloaded"});
  const planLink=page.getByRole("link",{name:/Director coverage/});
  await planLink.waitFor();
  await capture("Plan-list");
  await button("New research plan").click();
  const planPanel=page.getByRole("dialog");
  await page.getByLabel("Plan name").fill("Engineering candidates");
  await page.getByLabel("Find companies by").selectOption("industry");
  await page.getByLabel("Exact industry").fill("Robotics");
  await page.getByLabel("Country code (optional)").fill("US");
  await page.getByLabel("People per company").selectOption("1");
  await page.getByLabel("Exact job title").fill("Director");
  await page.getByLabel("Frequency").selectOption("weekly");
  await text("$0.015 total").waitFor();
  await capture("Plan-create");
  await page.setViewportSize({width:320,height:720});
  await capture("Plan-create-small");
  await button("Create proposal").scrollIntoViewIfNeeded();
  await capture("Plan-cost-small");
  await button("Create proposal").click();
  await button("Approve plan").waitFor();
  assert.ok(await button("Approve plan").isDisabled());
  await capture("Plan-check-small");
  await button("Close plan").click();
  await button("Confirm close").click();
  await text("This plan is closed. Its spending history remains available.").waitFor();
  await page.keyboard.press("Escape");
  await planPanel.waitFor({state:"hidden"});
  await page.getByLabel("Filter plans by status").selectOption("paused");
  await planLink.waitFor();
  await capture("Plan-list-small");
  await planLink.click();
  await button("Resume plan").waitFor();
  await page.setViewportSize({width:1230,height:880});
  assert.ok(await button("Resume plan").isDisabled());
  const consent=page.getByRole("checkbox",{name:/I approve up to/});
  assert.equal(await consent.count(),1);
  await consent.focus();
  await page.keyboard.press("Space");
  assert.ok(await consent.isChecked());
  await capture("Plan-confirm");
  await button("Resume plan").click();
  await button("Pause plan").waitFor();
  await capture("Plan-running");
  const tick=once(process,"message");
  process.send("run-approved");
  const [outcome]=await tick;
  assert.equal(outcome,"complete");
  await planPanel.getByRole("button",{name:"Refresh",exact:true}).click();
  await page.getByRole("heading",{name:"Run 1",exact:true}).waitFor();
  const taskLink=planPanel.getByRole("link",{name:"Task",exact:true});
  await taskLink.scrollIntoViewIfNeeded();
  await capture("Plan-receipts");
  await page.setViewportSize({width:320,height:740});
  await taskLink.scrollIntoViewIfNeeded();
  await capture("Plan-receipts-small");
  await taskLink.click();
  await page.getByRole("link",{name:"Review run 1",exact:true}).waitFor();
  const evidenceButton = page.getByRole("link", { name: "Company evidence", exact: true });
  assert.ok(await evidenceButton.evaluate(link => {
    const claim = link.closest("fieldset")?.querySelector("button");
    return claim && claim.getBoundingClientRect().top - link.getBoundingClientRect().bottom >= 7;
  }), "Allow space between the evidence and claim actions");
  await capture("Plan-review-task");
  await page.getByRole("link",{name:"Company evidence",exact:true}).click();
  await page.getByRole("link",{name:"View company",exact:true}).waitFor();
  await capture("Plan-evidence");
  assert.deepEqual(failures,[]);
  // End the admin page's live subscriptions before starting the second
  // person's session. The scenario tests cross-session markers separately.
  await page.goto("about:blank");
  stage = "member controls";
  const memberCookie = member.split("; ").find((v) => v.startsWith("scalar_admetos_session="));
  assert.ok(memberCookie);
  await context.addCookies([
    {
      name: memberCookie.split("=")[0],
      value: memberCookie.slice(memberCookie.indexOf("=") + 1),
      url: origin,
      httpOnly: true,
    },
  ]);
  await page.goto(origin+"/sales?view=domains",{waitUntil:"domcontentloaded"});
  await button("Review "+address).click();
  await text("View the inbox in settings.").waitFor();
  assert.equal(await button("Request history").count(),0);
  assert.equal(await button("Get Cloudflare price").count(),0);
  await capture("Domains-member");
  await page.goto(origin+"/autopilot",{waitUntil:"domcontentloaded"});
  await planLink.click();
  await button("Pause plan").click();
  await text("A workspace admin must approve this plan before it can run.").waitFor();
  assert.equal(await button("Resume plan").count(),0);
  assert.equal(await planPanel.getByRole("link",{name:"Review",exact:true}).count(),0);
  await capture("Plan-paused-member");
  await checkRecords({page,origin,capture,member:true});
  stage="Workbooks member";
  await checkBooks({page,origin,capture,member:true});
  await page.goto(origin+"/sales?view=domains",{waitUntil:"domcontentloaded"});
  await button("Review "+address).click();
  await text("View the inbox in settings.").waitFor();
  await page.goto(origin + "/settings?tab=agent", { waitUntil: "domcontentloaded" });
  await panel.getByText("No active app connections to show.").waitFor();
  assert.equal(await apps.count(),0);
  const agentAccess = page.getByRole("switch", { name: "Agents may use Scalar" });
  await agentAccess.waitFor();
  assert.equal(await agentAccess.isEnabled(), false);
  assert.equal(await button("Create key").count(), 0);
  await button("Show revoked (1)").waitFor();
  assert.equal(await page.getByText("Trace", { exact: true }).count(), 0);
  await capture("Agent-member");
  await page.goto(origin + "/sales?view=operations&hours=24", { waitUntil: "domcontentloaded" });
  await page.getByRole("table", { name: "Tool activity" }).waitFor();
  await capture("Operations-member");
  await button("Toggle theme").click();
  await page.locator("html:not(.dark)").waitFor();
  await capture("Operations-light");
  await mailQueues.scrollIntoViewIfNeeded();
  await capture("Operations-mail-light-small");
  await page.setViewportSize({width:1366,height:930});
  await mailQueues.scrollIntoViewIfNeeded();
  await capture("Operations-mail");
  await page.setViewportSize({width:320,height:740});
  await button("Toggle theme").click();
  await page.locator("html.dark").waitFor();
  await page.goto(origin + "/settings?tab=connections", { waitUntil: "domcontentloaded" });
  await text("Managed by your Admetos workspace admin.").waitFor();
  assert.equal(await voice.count(), 0);
  assert.equal(await workspaceChecks.count(),0);
  assert.equal(await button("Check Events").count(),0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin + "/settings?tab=sending", { waitUntil: "domcontentloaded" });
  const pause = button("Pause all sending");
  await pause.waitFor();
  assert.ok(await pause.isEnabled());
  assert.equal(await page.getByRole("switch", { name: "Autopilot" }).isEnabled(), false);
  await capture("Sending-member");
  await page.goto(origin + "/settings?tab=general", { waitUntil: "domcontentloaded" });
  await text("Workspace role").first().waitFor();
  await page.locator('[role="switch"][aria-label="Sounds"][aria-checked="true"]').waitFor();
  await sounds.click();
  await page.waitForFunction(()=>localStorage.getItem("scalar-sounds")==="off");
  await capture("Settings-member");
  const section = page.getByRole("combobox", { name: "Section" });
  assert.equal(await section.inputValue(), "general");
  await section.selectOption("connections");
  await text("Managed by your Admetos workspace admin.").waitFor();
  assert.equal(await section.inputValue(), "connections");
  await capture("Settings-picker");
  await section.selectOption("wallet");
  await text("Treg receipts").first().waitFor();
  assert.equal(await text("Scalar charges").count(),0);
  assert.equal(await text("Funding and transfer details").count(),0);
  await capture("Wallet-member");
  stage = "skills";
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto(origin + "/skills", { waitUntil: "domcontentloaded" });
  const skills = page.getByRole("searchbox", { name: "Search skills" });
  await skills.waitFor();
  const skillReady = () => page.getByRole("button", { name: "Copy skill", disabled: false }).waitFor();
  await skillReady();
  await capture("Skills");
  await button("Toggle theme").click();
  await page.locator("html:not(.dark)").waitFor();
  await skills.fill("sales_claim");
  await page.getByRole("heading", { name: "Coordinate a sales project" }).waitFor();
  await skillReady();
  const divider = page.getByRole("separator", { name: "Resize skills list" });
  await divider.focus();
  const beforeSplit = await divider.boundingBox();
  await page.keyboard.press("ArrowRight");
  await page.waitForFunction(
    (x) => document.querySelector('[data-slot="resizable-resize-trigger"]').getBoundingClientRect().x > x,
    beforeSplit.x,
  );
  const library = page.getByRole("region", { name: "Skills", exact: true });
  const bounds = await library.boundingBox();
  assert.ok(
    bounds && bounds.y > 80 && bounds.y + bounds.height < 850,
    "Skills reader must fit in the workspace",
  );
  await capture("Skills-fleet");
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text) => {
          if (!text.startsWith("---\nname: scalar-fleet\n")) throw new Error("Wrong file");
        },
      },
      configurable: true,
    }),
  );
  await button("Copy skill").click();
  await button("Copied").waitFor();
  const file = page.waitForEvent("download");
  await button("Download").click();
  const downloaded = await file;
  assert.equal(downloaded.suggestedFilename(), "scalar-fleet.md");
  assert.equal(await downloaded.failure(), null);
  await downloaded.delete();
  await skills.fill("not a workflow");
  await text("No skills match these filters.").waitFor();
  await button("Clear filters").click();
  await page.getByLabel("Filter skills").selectOption("Outreach");
  const catalog=createRequire(import.meta.url)("../../plugins/scalar/catalog.json");
  await text(catalog.filter(s=>s.group==="Outreach").length+" of "+catalog.length).waitFor();
  await page.setViewportSize({ width: 320, height: 740 });
  await capture("Skills-phone");
  await button("Handle replies and opt-outs").click();
  await skillReady();
  await capture("Skills-reply");
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async () => {
          throw new Error("Denied");
        },
      },
      configurable: true,
    }),
  );
  await button("Copy skill").click();
  await text("Clipboard unavailable. Select the Markdown below or download the file.").waitFor();
  await page.getByLabel("Skill Markdown").waitFor();
  await capture("Skills-clipboard");
  await button("Back to skills").click();
  await button("Handle replies and opt-outs").waitFor();
  await page.getByLabel("Filter skills").selectOption("");
  await skills.fill("treg");
  await skills.press("Enter");
  await page.getByRole("heading", { name: "Source with Treg" }).waitFor();
  await skillReady();
  await capture("Skills-treg");
  assert.deepEqual(failures, []);
  console.log(
    "Browser passed: desktop, phone, dark, policy validation, wallet charge, contact, history, dependency release, capacity, filter, task links.",
  );
} catch (e) {
  if (allowCapture && page && directory)
    await page
      .screenshot({ path: join(directory, "Browser-failure.png"), animations: "disabled" })
      .catch(() => {});
  if(stage.startsWith("Workbook")) console.error("Workbook frame",String(e.stack).split("\n").find(s=>s.includes("workbook-browser.mjs"))?.trim().slice(0,138));
  if (stage.startsWith("Records")) console.error("CRM test frame", String(e.stack).split("\n").find(s => s.includes("records-browser.mjs"))?.trim().slice(0, 138));
  console.error(
    "Browser failure",
    stage,
    e.name,
    String(e.message).split("\n")[0].slice(0, 120),
    failures.slice(0, 4),
  );
  process.exitCode = 1;
} finally {
  console.log("LAB sales-refresh",JSON.stringify([...salesTraffic].map(([view,{peak,total}])=>[view,peak,total])));
  await browser.close();
}
