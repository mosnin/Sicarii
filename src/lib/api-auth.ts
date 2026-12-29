import { createHash, randomBytes } from "node:crypto";
import { keyScope, type KeyScope } from "@/lib/mcp/key-profiles";
import { prisma } from "@/lib/prisma";
import type { User } from "@/generated/prisma/client";

const PREFIX = "scl_";

export function hashApiKey(plaintext: string): string {
  return createHash("sha256").update(plaintext).digest("hex");
}

/** Mint a new API key. The plaintext is returned once and never stored. */
export function generateApiKey(): {
  plaintext: string;
  hashedKey: string;
  prefix: string;
  last4: string;
} {
  const secret = randomBytes(24).toString("base64url"); // 32 url-safe chars
  const plaintext = `${PREFIX}${secret}`;
  return {
    plaintext,
    hashedKey: hashApiKey(plaintext),
    prefix: plaintext.slice(0, PREFIX.length + 4),
    last4: plaintext.slice(-4),
  };
}

/** Resolve only live credentials. Both discovery and tool execution use the
 * same scope. Recheck it under the database lock when work changes hands. */
export async function authenticateApiKeyDetailed(
  token?: string,
): Promise<{ user: User; keyId: string; keyName: string; scope: KeyScope } | null> {
  if (!token || !token.startsWith(PREFIX)) return null;
  const key = await prisma.apiKey.findUnique({
    where: { hashedKey: hashApiKey(token) },
    include: { user: { include: { admetosWorkspace: { select: { endedAt: true } } } } },
  });
  if (!key || key.revokedAt || key.user.admetosWorkspace?.endedAt) return null;
  const now = Date.now();
  const scope = keyScope(key, now);
  if (!scope) return null;
  // Coalesce activity stamps for high-volume agents. A slower replica must
  // never move the timestamp backwards, or touch a concurrently revoked key.
  const cutoff = new Date(now - 60_000);
  if (key.lastUsedAt === null || key.lastUsedAt < cutoff) {
    await prisma.apiKey
      .updateMany({
        where: { id: key.id, revokedAt: null, OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: cutoff } }] },
        data: { lastUsedAt: new Date(now) },
      })
      .catch(() => {});
  }
  return { user: key.user, keyId: key.id, keyName: key.name, scope };
}

/** Scalar's direct payment endpoints require full workspace authority.
 * Limited credentials are only usable through their declared MCP tools. */
export async function authenticateApiKey(token?: string): Promise<User | null> {
  const key = await authenticateApiKeyDetailed(token);
  return key?.scope.accessProfile === "workspace" ? key.user : null;
}

/** Pull the bearer token out of an Authorization header. */
export function bearerFromRequest(req: Request): string | undefined {
  const header = req.headers.get("authorization") ?? "";
  const [scheme, value] = header.split(" ");
  return scheme?.toLowerCase() === "bearer" && value ? value.trim() : undefined;
}
