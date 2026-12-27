import { OpError } from "@/lib/op-error";
import { requireSameView } from "@/lib/admetos/scope";
import { observed } from "@/lib/admetos/observability";
import { humanRoute, type HumanCtx } from "@/lib/outreach/send-routes";
import { cappedRequest } from "@/lib/rate-limit";
import type { Caller } from "./access";

type Read =
  | "workbook_plan"
  | "workbook_list"
  | "workbook_versions"
  | "workbook_runs"
  | "workbook_preview"
  | "fields"
  | "definition"
  | "values"
  | "history"
  | "query"
  | "views";
type Change =
  | "workbook_queue"
  | "workbook_save"
  | "workbook_archive"
  | "workbook_capture"
  | "workbook_apply"
  | "create_field"
  | "revise_field"
  | "archive_field"
  | "set"
  | "save_view"
  | "remove_view";
type File = "preview" | "import";
const reads = new Set<string>([
  "workbook_plan",
  "workbook_list",
  "workbook_versions",
  "workbook_runs",
  "workbook_preview",
  "fields",
  "definition",
  "values",
  "history",
  "query",
  "views",
]);
const files = new Set<string>(["preview", "import"]);
const admin = new Set<string>([
  "workbook_plan",
  "workbook_queue",
  "workbook_apply",
  "preview",
  "import",
  "create_field",
  "revise_field",
  "archive_field",
]);

export async function body(req: Request): Promise<Record<string, unknown>> {
  if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    throw new OpError("JSON required.", 415);
  const limited = await cappedRequest(
    req,
    req.url.split("?")[0].includes("/crm/import/") ? 1152 * 1024 : 256 * 1024,
  );
  if (!limited) throw new OpError("Reduce the size of this request.", 413);
  const value = await limited.json().catch(() => null);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new OpError("Expected a JSON object.");
  return value;
}
export function params(req: Request) {
  const search = new URL(req.url).searchParams;
  const values: Record<string, unknown> = Object.create(null);
  for (const [k, v] of search) {
    if (Object.hasOwn(values, k)) throw new OpError("Provide each parameter only once.");
    if (k === "archived") {
      if (v !== "true" && v !== "false") throw new OpError("Use true or false.");
      values[k] = v === "true";
    } else if (["ids", "records", "record", "fields"].includes(k)) {
      try {
        values[k] = JSON.parse(v);
      } catch {
        throw new OpError("Use JSON to identify records and fields.");
      }
    } else if (k === "take") values[k] = Number(v);
    else values[k] = v;
  }
  return values;
}
export function checkView(req: Request, { userId, actorId }: HumanCtx) {
  requireSameView(req, userId, actorId);
  const w = req.headers.get("x-crm-workspace"),
    a = req.headers.get("x-crm-actor");
  if (w !== null || a !== null) {
    if (w !== userId || a !== actorId)
      throw new OpError("Your CRM workspace changed. Reload before continuing.", 403);
  } else if (!req.headers.get("x-scalar-view")) {
    throw new OpError("Reload Scalar to confirm your workspace.", 428);
  }
}

type Route = (c: Caller, ctx: HumanCtx) => Promise<unknown>;
export async function crm(req: Request, action: Read | Change | File, fn: Route) {
  return observed(
    "scalar.crm." + action,
    async () => {
      const bucket = files.has(action) ? "crm-import" : reads.has(action) ? "crm-read" : "crm-edit";
      const limit = bucket === "crm-import" ? 15 : bucket === "crm-read" ? 120 : 40;
      const response = await humanRoute(
        "CRM " + action,
        bucket,
        limit,
        async (ctx) => {
          checkView(req, ctx);
          return fn({ userId: ctx.userId, actor: "human:" + ctx.actorId }, ctx);
        },
        admin.has(action),
      );
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    },
    req.headers.get("traceparent"),
    2,
  );
}
