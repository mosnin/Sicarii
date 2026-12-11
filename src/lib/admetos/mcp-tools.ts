/**
 * What each Scalar MCP tool does, for the Admetos policy plane (ADR 0025): the
 * manifest's `mcp.tools`, field for field (public/.well-known/admetos-app.json;
 * tests/admetos-conformance.test.ts holds the two equal and checks that every
 * tool the endpoint lists is declared here). The gateway trusts this and never
 * the caller, and treats a tool left out as destructive and irreversible.
 *
 * The MCP route reads it too, so the tools an Admetos token with only
 * `context:read` may call are exactly the ones declared `read`, and billing is
 * admin only.
 *
 *   read         changes nothing
 *   write        changes CRM records, and can be changed back
 *   destructive  deletes something for good (annotated destructiveHint)
 *   external     reaches outside Scalar (annotated openWorldHint): a paid
 *                provider, a phone call, a payment
 */

import { EXTRA_TOOL_DECLARATIONS } from "@/lib/mcp/tools";

export type ToolEffect = "read" | "write" | "destructive" | "external";

export interface ToolDeclaration {
  name: string;
  effect: ToolEffect;
  areas?: "billing"[];
}

const tools = (effect: ToolEffect, names: string[]): ToolDeclaration[] => names.map((name) => ({ name, effect }));

export const SCALAR_MCP_TOOLS: readonly ToolDeclaration[] = [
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
    // Admetos research (ADR 0033): research and the tool catalog, outside
    // Scalar. research_web, research_start and catalog_call are paid from the
    // Admetos wallet; the rest are free reads.
    "research_web",
    "research_start",
    "research_get",
    "catalog_search",
    "catalog_describe",
    "catalog_call",
  ]),
  // The outbound loop (Card 0020): sending, replies, campaigns, channels.
  ...EXTRA_TOOL_DECLARATIONS,
  { name: "buy_credits", effect: "external", areas: ["billing"] },
  { name: "buy_plan", effect: "external", areas: ["billing"] },
];

/** Tools an Admetos token with `context:read` alone may call. */
export const READ_TOOLS: ReadonlySet<string> = new Set(SCALAR_MCP_TOOLS.filter((t) => t.effect === "read").map((t) => t.name));

/** Tools that touch billing: a workspace admin's, as checkout is in the app. */
export const BILLING_TOOLS: ReadonlySet<string> = new Set(
  SCALAR_MCP_TOOLS.filter((t) => t.areas?.includes("billing")).map((t) => t.name),
);
