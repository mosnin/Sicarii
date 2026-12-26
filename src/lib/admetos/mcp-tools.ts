/**
 * What each Scalar MCP tool does, for the Admetos policy plane (ADR 0025): the
 * manifest's `mcp.tools`, field for field (public/.well-known/admetos-app.json;
 * tests/admetos-conformance.test.ts holds the two equal and checks that every
 * tool the endpoint lists is declared here). The gateway trusts this and never
 * the caller, and treats a tool left out as destructive and irreversible.
 *
 * The MCP route reads it too, so the tools an Admetos token with only
 * `context:read` may call are exactly the ones declared `read`, and billing
 * (buying credits or a plan, paid research) is admin only.
 *
 *   read         changes nothing
 *   write        changes CRM records, and can be changed back
 *   destructive  deletes something for good (annotated destructiveHint)
 *   external     reaches outside Scalar (annotated openWorldHint): a paid
 *                provider, a phone call, a payment
 */

import { EXTRA_TOOL_DECLARATIONS } from "@/lib/mcp/tools";

export type ToolEffect = "read" | "write" | "destructive" | "external";

/** Another of Scalar's tools, called with arguments pointed at the original call (`/arguments/...`, `/result/...`). */
export interface ToolCallTemplate {
  tool: string;
  arguments: Record<string, string>;
}

export interface ToolDeclaration {
  name: string;
  effect: ToolEffect;
  areas?: "billing"[];
  /** The argument naming the one record the call acts on (ADR 0031). */
  target?: { argument: string };
  /** How a call is taken back (ADR 0032): an inverse tool, `manual`, or `none`. */
  compensation?: "none" | "manual" | ToolCallTemplate;
  /** A read tool that shows the record after the call. */
  observe?: ToolCallTemplate;
}

const tools = (effect: ToolEffect, names: string[]): ToolDeclaration[] =>
  names.map((name) => ({ name, effect }));

const base: readonly ToolDeclaration[] = [
  ...tools("read", [
    "list_entities",
    "get_entity",
    "list_contacts",
    "get_contact",
    "list_emails",
    "list_social_messages",
    "search_crm",
    "list_swarm_runs",
    "get_swarm_run",
    "list_segments",
    "get_segment",
    "list_pipelines",
    "get_pipeline",
    "pipeline_metrics",
    "get_opportunity_review",
    "get_opportunity_committee",
    "pipeline_forecast",
    "get_autopilot_status",
    "recall",
    "get_balance",
    "get_usage",
    "list_contact_calls",
    "list_due_followups",
    "list_activities",
    "list_pending_drafts",
    "get_provenance",
    "list_variant_stats",
  ]),
  ...tools("write", [
    "create_entity",
    "update_entity",
    "create_contact",
    "update_contact",
    "save_email_context",
    "log_social_message",
    "create_segment",
    "update_segment",
    "create_pipeline",
    "add_to_pipeline",
    "update_pipeline_entry",
    "propose_autopilot_plan",
    "pause_autopilot",
    "remember",
    "log_call",
    "log_outreach",
    "add_activity",
    "create_variant",
    // Reads the pool's statistics, but has always needed context:write here.
    "select_variant",
  ]),
  ...tools("destructive", [
    "delete_entity",
    "delete_contact",
    "delete_segment",
    "remove_segment_member",
    "delete_pipeline",
    "remove_pipeline_entry",
  ]),
  ...tools("external", [
    "enrich_entity",
    "enrich_contact",
    "find_socials",
    "search_web",
    "find_companies",
    "maps_leads",
    "swarm_discover",
    "extract_contact_details",
    "google_search",
    "build_smart_segment",
    "verify_entity",
    "detect_tech",
    "place_call",
    "sync_call",
    "draft_breakups",
  ]),
  // Admetos research (ADR 0033): research and the tool catalog, outside
  // Scalar. research_web, research_start and catalog_call are paid from the
  // org's Admetos wallet, so they are billing: the gateway asks a person before
  // an agent spends, and only a workspace admin calls them with an Admetos
  // token. The rest are free reads.
  { name: "research_web", effect: "external", areas: ["billing"] },
  { name: "research_start", effect: "external", areas: ["billing"] },
  ...tools("external", ["research_get", "catalog_search", "catalog_describe"]),
  { name: "catalog_call", effect: "external", areas: ["billing"] },
  // Signals and BI panels (Goal 2, wave 2).
  ...tools("read", ["list_signals", "query_panel", "get_panel", "list_panels"]),
  {
    // Reaches the Admetos Graph and the paid enrichment provider; attaches signals it cannot take back on its own.
    name: "detect_signals",
    effect: "external",
    target: { argument: "urn" },
    compensation: "none",
    observe: { tool: "list_signals", arguments: { urn: "/arguments/urn" } },
  },
  {
    name: "save_panel",
    effect: "write",
    compensation: { tool: "delete_panel", arguments: { id: "/result/id" } },
    observe: { tool: "get_panel", arguments: { id: "/result/id" } },
  },
  { name: "delete_panel", effect: "destructive", compensation: "none" },
  // The outbound loop (Card 0020): sending, replies, campaigns, channels.
  ...EXTRA_TOOL_DECLARATIONS,
  { name: "buy_credits", effect: "external", areas: ["billing"] },
  { name: "buy_plan", effect: "external", areas: ["billing"] },
];

// Conditional provider calls still require the spending policy. The gateway
// makes its approval decision before any untrusted tool arguments are run.
const metered = new Set([
  "remember",
  "enrich_entity",
  "enrich_contact",
  "find_socials",
  "search_web",
  "find_companies",
  "maps_leads",
  "swarm_discover",
  "extract_contact_details",
  "google_search",
  "build_smart_segment",
  "place_call",
  "draft_breakups",
  "detect_signals",
  "add_lead",
  "draft_reply",
  "write_email",
  "suggest_offers",
  "preview_email",
  "draft_mention_reply",
  "verify_email",
]);
export const SCALAR_MCP_TOOLS: readonly ToolDeclaration[] = base.map((t) =>
  metered.has(t.name) ? { ...t, areas: ["billing"] } : t,
);

/** Tools an Admetos token with `context:read` alone may call. */
export const READ_TOOLS: ReadonlySet<string> = new Set(
  SCALAR_MCP_TOOLS.filter((t) => t.effect === "read").map((t) => t.name),
);

/** Tools that spend money (credits, a plan, the Admetos wallet): a workspace admin's, as checkout is in the app. */
export const BILLING_TOOLS: ReadonlySet<string> = new Set(
  SCALAR_MCP_TOOLS.filter((t) => t.areas?.includes("billing")).map((t) => t.name),
);
