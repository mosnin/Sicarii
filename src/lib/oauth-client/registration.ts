import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { siteOrigin } from "@/lib/admetos/config";
import type { ConsentTicket, ResolvedClient } from "@/lib/oauth-server";
import { documentRevision, readClientDocument, type ClientDocument } from "./document";
import { clientDocumentUrl } from "./transport";

export const metadataClient = (type: string) => type === "cimd" || type === "cimd-code";
export const mcpResource = () => siteOrigin() + "/api/mcp/mcp";
export class ChangedClient extends Error {}

export async function authorizationClient(id: string, actorId: string): Promise<ResolvedClient | null> {
  if (!clientDocumentUrl(id)) return null;
  const allowance = await checkRateLimit("oauth-document:" + actorId, 30, 300_000);
  if (!allowance.success) return null;
  const row = await prisma.oauthClient.findUnique({
    where: { clientId: id },
    select: { disabledAt: true, clientType: true },
  });
  if (row && (row.disabledAt || !metadataClient(row.clientType))) return null;
  const doc = await readClientDocument(id);
  if (!doc) return null;
  // Reserve no database rows until the person approves. The signed ticket
  // names the exact human-readable terms, identity and callback set.
  return {
    rowId: "pending:" + documentRevision(doc),
    clientId: id,
    name: doc.name,
    redirectUris: doc.redirectUris,
    scopes: ["mcp"],
    document: true,
    refresh: doc.refresh,
  };
}

export async function reviewedDocument(ticket: ConsentTicket) {
  if (!ticket.documentId) return;
  const doc = await readClientDocument(ticket.documentId);
  if (
    !doc ||
    ticket.clientRowId !== "pending:" + documentRevision(doc) ||
    ticket.scopes.length !== 1 ||
    ticket.scopes[0] !== "mcp" ||
    ticket.resource !== mcpResource() ||
    !doc.redirectUris.includes(ticket.redirectUri)
  )
    throw new ChangedClient();
  return doc;
}

export async function storeDocument(tx: Prisma.TransactionClient, doc: ClientDocument) {
  const data = {
    name: doc.name,
    redirectUris: doc.redirectUris,
    scopes: ["mcp"],
    clientType: doc.refresh ? "cimd" : "cimd-code",
  };
  // Native upsert plus the locked read keeps concurrent first consents on
  // one identity. An operator's disabled registration cannot be reactivated.
  const prior = await tx.oauthClient.upsert({
    where: { clientId: doc.clientId },
    create: { clientId: doc.clientId, ...data },
    update: { clientId: doc.clientId },
  });
  if (prior.disabledAt || !metadataClient(prior.clientType)) throw new ChangedClient();
  const client = await tx.oauthClient.update({ where: { id: prior.id }, data });
  return client.id;
}

/** A token request never triggers discovery for an unknown client. Call
 * only after matching a real code with PKCE or an active refresh token. */
export async function unchangedDocument(client: ResolvedClient, callback: string, revision: string | null) {
  if (!client.document) return !revision;
  if (!revision) return false;
  const current = await readClientDocument(client.clientId);
  return (
    !!current &&
    documentRevision(current) === revision &&
    current.name === client.name &&
    current.refresh === client.refresh &&
    current.redirectUris.includes(callback) &&
    client.redirectUris.includes(callback)
  );
}
