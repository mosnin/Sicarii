// Tool groups that live outside the main MCP route. Each module exports a
// register function taking the (Admetos-fenced) server; this index calls them
// all, so the route registers every group with one line.

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

type Register = (server: McpServer) => void;

const groups: Register[] = [];

export function registerExtraTools(server: McpServer): void {
  for (const register of groups) register(server);
}
