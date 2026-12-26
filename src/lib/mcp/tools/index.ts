import { registerSalesTools, SALES_TOOL_DECLARATIONS } from "./sales";
// Tool groups that live outside the main MCP route. Each module exports a
// register function taking the (Admetos-fenced) server and its declarations
// for the Admetos policy plane; this index registers them all.

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDeclaration } from "@/lib/admetos/mcp-tools";
import { registerSendingTools, SENDING_TOOL_DECLARATIONS } from "./sending";
import { registerRepliesTools, REPLIES_TOOL_DECLARATIONS } from "./replies";
import { registerCampaignTools, CAMPAIGNS_TOOL_DECLARATIONS } from "./campaigns";
import { registerChannelsTools, CHANNELS_TOOL_DECLARATIONS } from "./channels";
import { registerProspectingTools, PROSPECTING_TOOL_DECLARATIONS } from "./prospecting";

type Register = (server: McpServer) => void;

const groups: Register[] = [registerSendingTools, registerRepliesTools, registerCampaignTools, registerChannelsTools, registerProspectingTools, registerSalesTools];

export const EXTRA_TOOL_DECLARATIONS: readonly ToolDeclaration[] = [
  ...SENDING_TOOL_DECLARATIONS,
  ...REPLIES_TOOL_DECLARATIONS,
  ...CAMPAIGNS_TOOL_DECLARATIONS,
  ...CHANNELS_TOOL_DECLARATIONS,
  ...PROSPECTING_TOOL_DECLARATIONS,
  ...SALES_TOOL_DECLARATIONS,
];

export function registerExtraTools(server: McpServer): void {
  for (const register of groups) register(server);
}
