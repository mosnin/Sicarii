import { expect } from "vitest";

// Use real signed principals, the local Next handler and synthetic records.
// Do not export fixture values or session material into the proof summary.
export async function workbookJourney({ app, crmHeaders, tool, target, fieldRef, exact, log, projectId }) {
  const post = async (action, args) => {
    const r = await app.call("/api/crm/workbooks/" + action, {
      method: "POST",
      headers: crmHeaders,
      body: JSON.stringify(args),
    });
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toContain("no-store");
    return r.json();
  };
  const definition = {
    schemaVersion: 1,
    kind: "contact",
    maxCostMicros: 0,
    columns: [
      { id: "ceiling", label: "Ceiling", kind: "crm", field: { kind: "custom", ...fieldRef } },
      {
        id: "weighted",
        label: "Weighted",
        kind: "formula",
        expression: {
          op: "divide",
          args: [
            { op: "ref", column: "ceiling" },
            { op: "literal", type: "NUMBER", value: "2" },
          ],
        },
      },
    ],
  };
  const saved = await post("save", {
    name: "Renewal forecast",
    visibility: "WORKSPACE",
    definition,
    requestKey: "lab:forecast",
  });
  const workbook = { id: saved.id, revision: 1 },
    rows = [{ id: target.id }];
  const version = await tool("sales_workbooks", { kind: "contact", id: workbook.id });
  expect(version.items[0].version.definition).toEqual(definition);
  const q = { workbook, rows };
  const r = await tool("sales_evaluate_workbook", { ...q, columns: ["weighted"] });
  expect(r.rows[0].values).toEqual(["4503599627370496.5095"]);
  expect(r.summary.costMicros).toBe(0);
  const receipt = { ...q, review: r.review, requestKey: "lab:record-forecast" };
  const recorded = await tool("sales_capture_workbook", receipt);
  expect(recorded).toMatchObject({ updated: 0, replay: false });
  expect(await tool("sales_capture_workbook", receipt)).toMatchObject({ id: recorded.id, replay: true });
  const run = { id: workbook.id, runId: recorded.id };
  const logEntry = await post("runs", run);
  expect(logEntry.items[0].rows[0].trail.reads).toEqual([{ fieldId: fieldRef.fieldId, revision: 1 }]);
  expect(JSON.stringify(logEntry)).not.toContain(exact);
  const history = await tool("sales_workbook_runs", run);
  expect(history.items[0].action).toBe("CAPTURE");
  const human = await post("preview", q);
  expect(human.rows[0].values).toEqual([exact, r.rows[0].values[0]]);
  expect(human.review).not.toEqual(r.review);
  const personal = await tool("sales_save_workbook", {
    name: "Personal forecast",
    visibility: "PRIVATE",
    definition,
    requestKey: "lab:private-forecast",
  });
  expect((await post("list", { kind: "contact" })).items.some((b) => b.id === personal.id)).toBe(false);
  const contacts = await Promise.all(
    ["pilot01@vela.test", "pilot02@kestrel.test"].map(async (search) => {
      const result = await tool("sales_records", {
        query: { kind: "contact", schemaVersion: 2, search },
        columns: ["email"],
      });
      expect(result.rows).toHaveLength(1);
      expect(result.rows[0].cells[0]).toBe(search);
      return { id: result.rows[0].id };
    }),
  );
  const priceBook = await post("save", {
    name: "Job title checks",
    visibility: "WORKSPACE",
    requestKey: "lab:lookups",
    definition: {
      ...definition,
      maxCostMicros: 1000,
      columns: [
        {
          id: "role",
          label: "Role",
          kind: "enrichment",
          attribute: "jobTitle",
          freshForMinutes: 60,
        },
      ],
    },
  });
  const lookups = {
    projectId,
    workbook: { id: priceBook.id, revision: priceBook.revision },
    rows: contacts,
    maxCallMicros: 500,
  };
  const plan = await tool("sales_workbook_plan", lookups);
  expect(plan).toMatchObject({
    items: [{ reason: "eligible", source: "treg.people.enrich" }, { reason: "identity" }],
    summary: { lookups: 1, reviews: 1, maximumMicros: 500, costMicros: 0 },
    capacity: { fits: 1, waiting: 0 },
    canQueue: true,
  });
  const confirm = { ...lookups, confirmed: true, requestKey: "lab:lookup-queue", review: plan.review };
  const scheduled = await tool("sales_queue_workbook", confirm);
  expect(scheduled).toMatchObject({ queued: 1, reviews: 1, skipped: 1, maximumMicros: 500, replay: false });
  expect(await tool("sales_queue_workbook", confirm)).toMatchObject({ replay: true, id: scheduled.id });
  const snapshot = await tool("sales_workbook_runs", { id: priceBook.id, runId: scheduled.id });
  const task = snapshot.items[0].rows[0];
  expect(task).toMatchObject({ projectId, recordId: contacts[0].id, task: { state: "ready" } });
  const duplicate = await post("plan", lookups);
  expect(duplicate).toMatchObject({
    items: [{ reason: "assigned", taskId: task.taskId }, { reason: "identity" }],
    canQueue: false,
  });
  log("workbook", {
    queued: 1,
    skipped: 1,
    replay: true,
    exact: true,
    records: rows.length,
    humanChecked: true,
    private: true,
    logged: 1,
    charged: 0,
  });
}

export async function poggleJourney({ w, tool, token, rpc, log, encoding, projectId }) {
  const source = process.env.SCALAR_LAB_POGGLE;
  if (!source) return;
  const { AdmetosSources } = await import(/* @vite-ignore */ source);
  const created = await tool("create_entity", {
    name: "Lab Accounts",
    domain: "lab-accounts.test",
    notes: "Private operating notes",
  });
  const id = created.id;
  expect(id).toBeTruthy();
  await tool("create_contact", {
    name: "Pilot Admin",
    email: "admin@lab-accounts.test",
    company: "Lab Accounts",
    entityId: id,
    notes: "No cross-product disclosure",
  });
  const full = await tool("get_entity", { id });
  expect(full.contacts).toHaveLength(1);
  const summary = await tool("get_entity", { id, summary: true });
  expect(summary).toEqual({ id, status: full.status, updatedAt: full.updatedAt });
  const urn = "urn:admetos:scalar:company:" + id;
  const called = [];
  const params = {
    team: "northwind",
    org: w.orgId,
    project: projectId,
    budget: 2,
    gatewayToken: token,
    checks: [
      { key: "status", via: "product", urn, expect: { status: summary.status } },
      { key: "version", via: "product", urn, expect: { updatedAt: summary.updatedAt } },
      { key: "negative", via: "product", urn, expect: { status: "LOST" } },
    ],
    fetch: async (url, init) => {
      if (String(url) !== "https://admetos.si/mcp/northwind" || init.method !== "POST")
        throw Error("Unexpected Poggle route");
      const call = JSON.parse(init.body);
      if (call.params?.name === "admetos_call") called.push(call.params.arguments);
      // Test transport only. Run the identical request body through the local
      // gateway mount. Credentials were created for this one test process.
      return rpc.local(init);
    },
  };
  const host = new AdmetosSources(params);
  const results = await host.check(["status", "version", "negative"]);
  expect(results.map((r) => r.status)).toEqual(["match", "match", "different"]);
  expect(JSON.stringify(results)).not.toContain(id);
  expect(called).toHaveLength(1);
  expect(called[0].arguments).toEqual({ id, summary: true });
  expect(called[0].name).toMatch(/^read:[a-f0-9]{64}:scalar_get_entity$/);
  const second = await host.check(["status"]);
  expect(second[0].status).toBe("match");
  expect(called).toHaveLength(2);
  const wrong = await new AdmetosSources({ ...params, org: w.second }).check(["status"]);
  expect(wrong[0]).toMatchObject({ status: "unknown", reason: "wrong_workspace" });
  expect(called).toHaveLength(2);
  const cost = (x) => encoding?.encode(JSON.stringify(x)).length;
  log("poggle", {
    checks: results.length,
    grouped: 1,
    wrongWorkspace: "blocked",
    fullBytes: Buffer.byteLength(JSON.stringify(full)),
    summaryBytes: Buffer.byteLength(JSON.stringify(summary)),
    fullTokens: cost(full),
    summaryTokens: cost(summary),
  });
}
