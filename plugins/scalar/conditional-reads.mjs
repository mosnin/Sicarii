// Host only. The caller owns the already authenticated MCP transport.
// One reader per connection. Close before reconnect, account or team change.
const supported = new Set([
  "sales_outbox",
  "sales_review_copy",
  "sales_analytics",
  "sales_campaign_outcomes",
  "sales_fields",
  "sales_workbooks",
  "sales_workbook_runs",
  "sales_workbook_plan",
  "sales_evaluate_workbook",
  "sales_records",
  "sales_field_history",
  "sales_views",
  "sales_work",
  "sales_task",
  "sales_plan",
  "sales_operations",
  "sales_guide",
  "sales_sources",
  "sales_knowledge",
  "sales_check_claims",
  "sales_sdr",
  "sales_sdr_capacity",
  "sales_budget",
  "sales_research_plans",
  "sales_mailboxes",
]);

export class ScalarReadError extends Error {
  constructor(code) {
    super("Scalar read stopped (" + code + ").");
    this.code = code;
  }
}
const refuse = (code) => {
  throw new ScalarReadError(code);
};
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const maxBytes = 256 * 1024;
const textEncoder = new TextEncoder();
function encode(v) {
  let text;
  try {
    text = JSON.stringify(v);
  } catch {
    refuse("input");
  }
  if (
    !text ||
    text.length > maxBytes ||
    textEncoder.encode(text).length > maxBytes ||
    !object(JSON.parse(text))
  )
    refuse("input");
  return text;
}
function successful(r) {
  return (
    object(r) &&
    !("error" in r) &&
    (r.isError === undefined || r.isError === false) &&
    r.structuredContent?.status !== "pending_approval"
  );
}

/**
 * Create an explicitly allowlisted read adapter. Pass the initialize result,
 * the host's expected workspace, its policy callback and a tools/call
 * transport returning the MCP result. No credentials or gateway URLs here.
 */
export function scalarReads({ workspace, initializeResult, tools, review, callTool }) {
  const selected = initializeResult?._meta?.["com.admetos/workspace"];
  if (
    !object(workspace) ||
    typeof workspace.id !== "string" ||
    !workspace.id.trim() ||
    typeof workspace.slug !== "string" ||
    !workspace.slug.trim() ||
    selected?.id !== workspace.id ||
    selected?.slug !== workspace.slug
  )
    refuse("workspace");
  if (
    !Array.isArray(tools) ||
    tools.length === 0 ||
    tools.some((n) => !supported.has(n)) ||
    typeof review !== "function" ||
    typeof callTool !== "function"
  )
    refuse("configuration");
  const expected = Object.freeze({ id: workspace.id, slug: workspace.slug });
  const permitted = new Set(tools);
  const controller = new AbortController();
  const signal = controller.signal;
  const catalog = new Map();
  const active = () => {
    if (signal.aborted) refuse("closed");
  };
  function close() {
    catalog.clear();
    controller.abort();
  }
  async function request(name, args) {
    active();
    let result;
    try {
      result = await callTool({ name, arguments: args }, signal);
    } catch {
      active();
      refuse("transport");
    }
    active();
    if (!successful(result))
      refuse(result?.structuredContent?.status === "pending_approval" ? "approval" : "declined");
    return result;
  }
  async function describe(name) {
    const d = await request("admetos_describe", { name });
    const spec = d.structuredContent;
    const condition = d._meta?.["com.admetos/read"];
    if (
      !object(spec) ||
      spec.name !== name ||
      spec.app !== "scalar" ||
      spec.annotations?.readOnlyHint !== true ||
      spec.annotations?.destructiveHint === true ||
      !object(spec.inputSchema) ||
      spec.inputSchema.type !== "object" ||
      typeof condition !== "string" ||
      !/^read:[0-9a-f]{64}:scalar_[a-z_]+$/.test(condition) ||
      condition.split(":")[2] !== name
    )
      refuse("unconfirmed");
    return { condition, schema: encode(spec.inputSchema) };
  }
  async function read(tool, args = {}) {
    active();
    if (!permitted.has(tool)) refuse("scope");
    // Snapshot the exact arguments before any await. Policy gets a copy.
    const payload = encode(args);
    const name = "scalar_" + tool;
    if (!catalog.has(name)) catalog.set(name, describe(name));
    const pending = catalog.get(name);
    let result;
    try {
      const { condition, schema } = await pending;
      active();
      let yes;
      try {
        yes = await review(
          { workspace: expected, tool, inputSchema: JSON.parse(schema), arguments: JSON.parse(payload) },
          signal,
        );
      } catch {
        active();
        refuse("policy");
      }
      if (yes !== true) refuse("policy");
      active();
      result = await request("admetos_call", { name: condition, arguments: JSON.parse(payload) });
    } catch (e) {
      if (catalog.get(name) === pending) catalog.delete(name);
      throw e;
    }
    // Scalar returns exactly one JSON text part. Never forward control
    // metadata, a hold, a tool error or a bare instruction to the model.
    if (!Array.isArray(result.content) || result.content.length !== 1 || result.content[0]?.type !== "text")
      refuse("response");
    const text = result.content[0].text;
    if (
      typeof text !== "string" ||
      text.length > 1024 * 1024 ||
      textEncoder.encode(text).length > 1024 * 1024
    )
      refuse("response");
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      refuse("response");
    }
    if (!object(value) && !Array.isArray(value)) refuse("response");
    if (value.status === "pending_approval") refuse("approval");
    return { trusted: false, value };
  }
  return Object.freeze({ read, close });
}
