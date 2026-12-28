// Host adapter for Admetos workspace /all connections. This function
// describes tools only. Keep authority checks and invocation separate.
const filter = "com.admetos/tool-filter";
const record = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const stop = (reason) => {
  throw new Error("Scalar discovery stopped (" + reason + ").");
};

export async function discoverScalarTools({ workspace, initializeResult, names, listTools, signal }) {
  const selected = initializeResult?._meta?.["com.admetos/workspace"];
  if (
    !record(workspace) ||
    !record(selected) ||
    typeof workspace.id !== "string" ||
    !workspace.id.trim() ||
    typeof workspace.slug !== "string" ||
    !workspace.slug.trim() ||
    selected.id !== workspace.id ||
    selected.slug !== workspace.slug
  )
    stop("workspace");
  if (
    typeof listTools !== "function" ||
    !Array.isArray(names) ||
    !names.length ||
    names.length > 100 ||
    new Set(names).size !== names.length
  )
    stop("selection");
  const local = [...names];
  for (const name of local) {
    if (typeof name !== "string" || !/^[a-z][a-z0-9_]{0,56}$/.test(name)) stop("selection");
  }
  const requested = new Set(local.map((name) => "scalar_" + name));
  if (signal?.aborted) stop("closed");
  let response;
  try {
    response = await listTools({ _meta: { [filter]: { app: "scalar", names: [...local] } } }, signal);
  } catch {
    stop(signal?.aborted ? "closed" : "transport");
  }
  if (signal?.aborted) stop("closed");
  if (
    !record(response) ||
    "error" in response ||
    response._meta?.[filter]?.app !== "scalar" ||
    "nextCursor" in response ||
    !Array.isArray(response.tools) ||
    response.tools.length > requested.size
  )
    stop("unconfirmed");
  const found = new Map();
  for (const tool of response.tools) {
    if (
      !record(tool) ||
      !requested.has(tool.name) ||
      found.has(tool.name) ||
      !record(tool.inputSchema) ||
      tool.inputSchema.type !== "object"
    )
      stop("unconfirmed");
    found.set(tool.name, tool);
  }
  return {
    tools: [...requested].filter((name) => found.has(name)).map((name) => found.get(name)),
    unavailable: local.filter((name) => !found.has("scalar_" + name)),
  };
}
