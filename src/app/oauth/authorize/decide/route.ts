import { observed } from "@/lib/admetos/observability";
import { getPublicOrigin } from "mcp-handler";
import { prisma } from "@/lib/prisma";
import { ChangedClient, reviewedDocument } from "@/lib/oauth-client/registration";
import { cappedRequest, OAUTH_BODY_CAP, bodyTooLarge } from "@/lib/rate-limit";
import { getAuthContextOrNull } from "@/lib/auth-utils";
import { isAdmetosEnabled } from "@/lib/admetos/config";
import { issueAuthorizationCode, verifyConsentTicket } from "@/lib/oauth-server";

export const dynamic = "force-dynamic";

/**
 * The consent screen's decision. Everything that matters is carried in the
 * HMAC-signed ticket the page issued, not in the form fields, so a cross-site
 * POST cannot approve a grant on a signed-in person's behalf: an attacker
 * cannot forge a ticket, and a stolen one only works for the human it was
 * rendered for.
 */
export async function POST(req: Request) {
  return observed("scalar.oauth.consent", () => handle(req), req.headers.get("traceparent"), 2);
}

async function handle(req: Request) {
  const small = await cappedRequest(req, OAUTH_BODY_CAP);
  if (!small) return bodyTooLarge({});
  const form = await small.formData().catch(() => null);
  if (!form) return new Response("Expected a form submission", { status: 400 });

  if (["ticket", "decision", "accountId"].some((key) => form.getAll(key).length > 1))
    return new Response("Check the connection and try again.", { status: 400 });
  const ticket = verifyConsentTicket(String(form.get("ticket") ?? ""));
  if (!ticket) {
    return new Response("This consent screen has expired. Start the connection again.", {
      status: 400,
    });
  }

  const ctx = await getAuthContextOrNull();
  if (!ctx) return new Response("Sign in and start the connection again.", { status: 401 });
  const { actor } = ctx;
  // The ticket belongs to one human. Anyone else presenting it gets nothing.
  if (actor.id !== ticket.userId || (ticket.contextId && ticket.contextId !== ctx.account.id)) {
    return new Response("This consent screen belongs to a different session.", { status: 403 });
  }

  const changed = () =>
    new Response("The connection changed or was already reviewed. Start a new connection.", { status: 409 });
  let document;
  try {
    document = await reviewedDocument(ticket);
  } catch (error) {
    if (error instanceof ChangedClient) return changed();
    throw error;
  }
  const target = new URL(ticket.redirectUri);
  if (ticket.state) target.searchParams.set("state", ticket.state);
  // RFC 9207: the response names the issuer the metadata advertises, so a client can tell which server answered.
  target.searchParams.set("iss", getPublicOrigin(req));

  if (String(form.get("decision")) !== "approve") {
    target.searchParams.set("error", "access_denied");
    return Response.redirect(target.toString(), 303);
  }

  // The account being exposed must be one this human may actually act for:
  // their own row, or a workspace they are a member of. With Sign in with
  // Admetos, only the workspace this session's token vouched for.
  const accountId = String(form.get("accountId") ?? "");
  let allowed = accountId === actor.id;
  if (!allowed && isAdmetosEnabled()) {
    allowed = accountId === ctx.account.id;
  } else if (!allowed && accountId) {
    const membership = await prisma.teamMember.findUnique({
      where: { workspaceId_userId: { workspaceId: accountId, userId: actor.id } },
    });
    allowed = Boolean(membership);
  }
  if (!allowed) return new Response("You cannot share that account.", { status: 403 });

  let code;
  try {
    code = await issueAuthorizationCode({
      document,
      decisionId: ticket.decisionId,
      clientRowId: ticket.clientRowId,
      userId: actor.id,
      accountId,
      scopes: ticket.scopes,
      redirectUri: ticket.redirectUri,
      codeChallenge: ticket.codeChallenge,
      resource: ticket.resource ?? null,
    });
  } catch (error) {
    if (error instanceof ChangedClient || (error as { code?: string })?.code === "P2002") return changed();
    throw error;
  }
  target.searchParams.set("code", code);
  return Response.redirect(target.toString(), 303);
}
