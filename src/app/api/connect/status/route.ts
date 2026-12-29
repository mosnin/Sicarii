import { humanRoute } from "@/lib/channels/route";
import { connectStatus } from "@/lib/channels/connect";

// GET /api/connect/status - has an agent connected yet, the MCP URL, and
// ready-to-paste config for Claude Code, Claude desktop, Codex and Cursor
// (with a placeholder where the key goes, never a real key).
export async function GET() {
  return humanRoute("GET /api/connect/status", { bucket: "connect-status", limit: 120 }, async (user) => connectStatus(user.id));
}
