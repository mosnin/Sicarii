// The Moment 4 handshake, backend (Card 0020, gap row 56): has an agent ever
// reached this workspace, where is the MCP server, and the exact text to paste
// into each client. Never includes a real key: snippets carry a placeholder the
// person swaps for a key minted in Settings (or they use OAuth where the
// client supports it, which needs no key at all).

import { prisma } from "@/lib/prisma";
import { appBaseUrl } from "@/lib/channels/app-url";

export const KEY_PLACEHOLDER = "scl_your_key_here";

export function mcpUrl(): string {
  return `${appBaseUrl()}/api/mcp/mcp`;
}

export function connectSnippets(url: string, key = KEY_PLACEHOLDER) {
  return {
    claudeCode: {
      label: "Claude Code",
      where: "Run in a terminal",
      text: `claude mcp add --transport http scalar ${url} --header "Authorization: Bearer ${key}"`,
    },
    claudeDesktop: {
      label: "Claude desktop",
      where: "Settings, Connectors, Add custom connector: paste the URL and sign in with Scalar (OAuth, no key). Or add this to claude_desktop_config.json:",
      url,
      text: JSON.stringify(
        {
          mcpServers: {
            scalar: {
              command: "npx",
              args: ["-y", "mcp-remote", url, "--header", "Authorization:${SCALAR_AUTH}"],
              env: { SCALAR_AUTH: `Bearer ${key}` },
            },
          },
        },
        null,
        2,
      ),
    },
    codex: {
      label: "Codex",
      where: "Add to ~/.codex/config.toml, then set SCALAR_API_KEY in your shell",
      text: [`[mcp_servers.scalar]`, `url = "${url}"`, `bearer_token_env_var = "SCALAR_API_KEY"`, ``, `# export SCALAR_API_KEY=${key}`].join("\n"),
    },
    cursor: {
      label: "Cursor",
      where: "Add to ~/.cursor/mcp.json (or .cursor/mcp.json in a project)",
      text: JSON.stringify({ mcpServers: { scalar: { url, headers: { Authorization: `Bearer ${key}` } } } }, null, 2),
    },
  };
}

/** Has any agent call reached this workspace yet, and when was the latest. */
export async function connectStatus(userId: string) {
  const [firstCall, lastCall, keyUse, oauthUse, activeKeys] = await Promise.all([
    prisma.agentCallLog.findFirst({ where: { userId }, orderBy: { createdAt: "asc" }, select: { createdAt: true, tool: true, actorLabel: true } }),
    prisma.agentCallLog.findFirst({ where: { userId }, orderBy: { createdAt: "desc" }, select: { createdAt: true, tool: true, actorLabel: true, allowed: true } }),
    prisma.apiKey.findFirst({ where: { userId, lastUsedAt: { not: null } }, orderBy: { lastUsedAt: "desc" }, select: { lastUsedAt: true, name: true } }),
    prisma.oauthToken.findFirst({
      where: { lastUsedAt: { not: null }, grant: { accountId: userId } },
      orderBy: { lastUsedAt: "desc" },
      select: { lastUsedAt: true, grant: { select: { client: { select: { name: true } } } } },
    }),
    prisma.apiKey.findMany({ where: { userId, revokedAt: null }, select: { id: true, name: true, prefix: true, last4: true, lastUsedAt: true }, take: 20 }),
  ]);
  const lastSeen = [lastCall?.createdAt, keyUse?.lastUsedAt, oauthUse?.lastUsedAt]
    .filter((d): d is Date => d instanceof Date)
    .sort((a, b) => b.getTime() - a.getTime())[0];
  const url = mcpUrl();
  return {
    connected: !!(firstCall || keyUse || oauthUse),
    firstCall: firstCall ?? null,
    lastCall: lastCall ?? null,
    lastSeenAt: lastSeen ?? null,
    via: oauthUse && (!keyUse || oauthUse.lastUsedAt! > keyUse.lastUsedAt!) ? { kind: "oauth", name: oauthUse.grant.client.name } : keyUse ? { kind: "api_key", name: keyUse.name } : null,
    keys: activeKeys.map((k) => ({ id: k.id, name: k.name, hint: `${k.prefix}...${k.last4}`, lastUsedAt: k.lastUsedAt })),
    mcpUrl: url,
    sseUrl: `${appBaseUrl()}/api/mcp/sse`,
    snippets: connectSnippets(url),
  };
}
