import assert from "node:assert/strict";

// The first read uses the real signed Scalar API. The disposable service
// does not receive a Vercel identity. Then use simulated results only to
// inspect the UI without sending local credentials to any external site.
export async function serviceBrowser(page, origin, capture) {
  const url = origin + "/api/settings/service-checks";
  const before = page.viewportSize();
  const summary = page.locator("#workspace-checks summary").filter({ hasText: "Public service checks" });
  const refresh = page.getByRole("button", { name: "Refresh history", exact: true });
  const read = page.waitForResponse((r) => r.url() === url);
  await summary.click();
  const real = await read;
  assert.equal(real.status(), 200);
  assert.ok(real.headers()["cache-control"].includes("no-store"));
  assert.ok(real.request().headers()["x-scalar-view"]);
  assert.deepEqual(await real.json(), { state: "unconfigured" });
  await page.getByText("Connect this deployment to the Cloudflare receiver", { exact: false }).waitFor();
  const shot = async (name) => {
    await summary.evaluate((e) => e.scrollIntoView({ block: "start" }));
    await capture("Service-" + name);
  };
  await shot("unconfigured");
  const now = Date.now();
  const results = [
    ["homepage", 200, "ok"],
    ["health", 429, "http"],
    ["discovery", 200, "ok"],
    ["mcp_challenge", 401, "ok"],
    ["manifest", 404, "http"],
    ["skills", 200, "ok"],
  ];
  let run = 0;
  await page.route(url, async (route) => {
    run++;
    if (run === 1) return route.abort("failed");
    const recovered = run >= 4,
      empty = run === 2;
    const report = {
      stage: "preview",
      at: now,
      last: now - 120000,
      next: now + 780000,
      observed: empty ? 0 : 92,
      previous: empty ? 0 : 96,
      expected: 96,
      latest: empty ? null : now - 119000,
      allPassed: empty ? 0 : recovered ? 90 : 87,
      checks: results.map(([name, code, reason], i) => ({
        name,
        status: empty ? null : recovered && reason === "http" ? 200 : code,
        result: empty ? null : recovered ? "ok" : reason,
        latencyMs: empty ? null : 740 + i * 40,
        passed: empty ? 0 : reason === "ok" ? 92 : recovered ? 90 : 87,
        priorPassed: empty ? 0 : 95,
        p95Ms: empty ? null : 840 + i * 70,
        lastFailure:
          empty || reason === "ok"
            ? null
            : { at: now - 119000 - (recovered ? 900000 : 0), status: code, result: reason },
      })),
    };
    return route.fulfill({ json: { state: "available", report } });
  });
  try {
    await refresh.click();
    await page.getByText("Network error. Check your connection and try again.", { exact: true }).waitFor();
    await shot("retry");
    await refresh.click();
    await page.getByText("Waiting for the first reading").waitFor();
    await shot("empty");
    await refresh.click();
    await page.getByText("2 checks failed").waitFor();
    await page.setViewportSize({ width: 320, height: 740 });
    await shot("320");
    const detail = page.getByRole("button", { name: /^Health report details/ });
    await detail.focus();
    await page.keyboard.press("Enter");
    await page.locator("#probe-health").getByText("In the previous 24 hours, 95 of 96 passed.", { exact: false }).waitFor();
    await shot("details");
    await page.setViewportSize({ width: 1280, height: 910 });
    await shot("desktop");
    await page.getByRole("button", { name: "Toggle theme" }).click();
    await page.locator("html:not(.dark)").waitFor();
    await shot("light");
    await refresh.click();
    await page.getByText("All six checks passed").waitFor();
    assert.equal(await detail.getAttribute("aria-expanded"), "true");
    await shot("recovery");
    await page.getByRole("button", { name: "Toggle theme" }).click();
    await page.locator("html.dark").waitFor();
    await summary.click();
    await refresh.waitFor({ state: "detached" });
    assert.equal(run, 4);
  } finally {
    await page.unroute(url);
    await page.setViewportSize(before);
  }
}
