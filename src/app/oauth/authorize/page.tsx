import Link from "next/link";
import { randomUUID } from "node:crypto";
import { authorizationClient, mcpResource } from "@/lib/oauth-client/registration";
import { clientDocumentUrl } from "@/lib/oauth-client/transport";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getPublicOrigin } from "mcp-handler";
import { LogoMark } from "@/components/brand/logo-mark";
import { Button } from "@/components/ui/button";
import { getAuthContextOrNull } from "@/lib/auth-utils";
import { listUserWorkspaces, workspaceDisplayName } from "@/lib/workspace";
import { isAdmetosEnabled } from "@/lib/admetos/config";
import {
  DEFAULT_SCOPES,
  SCOPE_DESCRIPTIONS,
  matchRedirectUri,
  narrowScopes,
  parseScopes,
  resolveClient,
  signConsentTicket,
} from "@/lib/oauth-server";

export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

function one(params: SearchParams, key: string): string | null {
  const value = params[key];
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

/** Rebuild this request's URL so /sign-in can send the person straight back to
 *  the same authorization request, query intact. */
function selfUrl(params: SearchParams): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === "string") query.set(key, value);
    else if (Array.isArray(value) && value[0]) query.set(key, value[0]);
  }
  return `/oauth/authorize?${query.toString()}`;
}

/** A dead end that never redirects: shown when the client or the redirect URI
 *  cannot be trusted, so a bad URI is never handed a code or an error. */
function AuthorizeError({ title, detail }: { title: string; detail: string }) {
  return (
    <Shell>
      <p className="twenty-label">Authorization</p>
      <h1 className="mt-1 text-xl font-semibold text-foreground">{title}</h1>
      <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{detail}</p>
      <p className="mt-4 text-sm text-muted-foreground">
        Nothing was shared. Close this window and start the connection again from the app that sent you here.
      </p>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="app-shell flex min-h-screen flex-col items-center justify-center bg-muted/40 px-4 py-6 sm:py-12">
      <div className="flex w-full max-w-sm flex-col items-center">
        <Link
          href="/"
          aria-label="Scalar"
          className="mb-6 flex size-10 items-center justify-center rounded-[8px] border border-border bg-card"
        >
          <LogoMark className="size-6" />
        </Link>
        <div className="w-full rounded-[8px] border border-border bg-card p-5">{children}</div>
      </div>
    </div>
  );
}

/**
 * The consent screen uses the current Admetos session: a signed-out
 * visitor is sent to /sign-in and returns to this exact URL. Nothing is minted
 * here; approving POSTs a signed ticket to /oauth/authorize/decide, which mints
 * the code server side.
 */
export default async function AuthorizePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  if (Object.values(params).some(Array.isArray)) {
    return (
      <AuthorizeError
        title="Check this connection"
        detail="The request repeats an authorization parameter."
      />
    );
  }

  const clientId = one(params, "client_id");
  const redirectUri = one(params, "redirect_uri");
  const state = one(params, "state");
  const responseType = one(params, "response_type");
  const codeChallenge = one(params, "code_challenge");
  const challengeMethod = one(params, "code_challenge_method");
  const named = !!clientId && !!clientDocumentUrl(clientId);
  const requestedResource = one(params, "resource");
  const resource = named ? (requestedResource ?? mcpResource()) : requestedResource;

  // URL clients are read only after a real sign-in, with a small per-person
  // allowance. A token request alone can never cause a new registration.
  const signedIn = named ? await getAuthContextOrNull() : null;
  if (named && !signedIn) redirect(`/sign-in?redirect_url=${encodeURIComponent(selfUrl(params))}`);
  if (
    named &&
    (responseType !== "code" ||
      challengeMethod !== "S256" ||
      !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge ?? "") ||
      !redirectUri ||
      resource !== mcpResource())
  ) {
    return (
      <AuthorizeError
        title="Check this connection"
        detail="The client needs an exact callback, the Scalar MCP resource and an S256 challenge."
      />
    );
  }

  // The client and its redirect URI are settled BEFORE anything is redirected
  // anywhere. An unregistered URI renders an error page; it is never used.
  const client =
    signedIn && clientId
      ? await authorizationClient(clientId, signedIn.actor.id)
      : await resolveClient(clientId);
  if (!client) {
    return (
      <AuthorizeError
        title="Unknown application"
        detail={
          named
            ? "Scalar could not confirm this client’s public metadata. Check its address and try again."
            : "The client_id in this link is not registered with Scalar."
        }
      />
    );
  }
  if (!matchRedirectUri(client.redirectUris, redirectUri)) {
    return (
      <AuthorizeError
        title="Unregistered redirect address"
        detail={`${client.name} asked Scalar to return you to an address it has not registered. Scalar only ever returns an authorization code to a redirect URI that matches a registered one exactly.`}
      />
    );
  }

  // From here the redirect URI is trusted, so protocol errors go back to the
  // client the way the spec asks for.
  // RFC 9207: name the issuer the metadata advertises, worked out from this request the same way.
  const h = await headers();
  const issuer = getPublicOrigin(new Request(`http://${h.get("host") ?? "localhost"}/`, { headers: h }));
  const bounce = (error: string, description: string) => {
    const target = new URL(redirectUri as string);
    target.searchParams.set("error", error);
    target.searchParams.set("error_description", description);
    if (state) target.searchParams.set("state", state);
    target.searchParams.set("iss", issuer);
    redirect(target.toString());
  };

  if (responseType !== "code") bounce("unsupported_response_type", "Only response_type=code is supported");
  if (!/^[A-Za-z0-9_-]{43}$/.test(codeChallenge ?? ""))
    bounce("invalid_request", "PKCE is required: send an S256 code_challenge");
  if (challengeMethod !== "S256") {
    bounce("invalid_request", "code_challenge_method must be S256; plain is not accepted");
  }

  // A client that asks for nothing gets the standard default set, narrowed to
  // what it registered. A client whose registered set has nothing in common
  // with the default (an MCP client that only ever holds "mcp", say) gets its
  // own set rather than an empty grant it cannot use.
  const requested = parseScopes(one(params, "scope"));
  const defaults = narrowScopes(resource === mcpResource() ? ["mcp"] : DEFAULT_SCOPES, client.scopes);
  const scopes = requested.length
    ? narrowScopes(requested, client.scopes)
    : defaults.length
      ? defaults
      : narrowScopes(client.scopes, client.scopes);
  if (resource && scopes.includes("mcp") && resource !== mcpResource())
    bounce("invalid_target", "Use the Scalar MCP resource from discovery");
  if (resource === mcpResource() && !scopes.includes("mcp"))
    bounce("invalid_scope", "This client needs the mcp scope for Scalar tools");
  if (scopes.length === 0)
    bounce("invalid_scope", "None of the requested scopes are available to this client");

  // Identity: the product's own session. Signed out means sign in and come back
  // to the same authorization request.
  const ctx = signedIn ?? (await getAuthContextOrNull());
  if (!ctx) {
    redirect(`/sign-in?redirect_url=${encodeURIComponent(selfUrl(params))}`);
  }
  const { actor } = ctx;

  // Which account the person is about to expose: their own, or a team workspace
  // they belong to. The grant is bound to whichever they pick. With Sign in
  // with Admetos the only workspace offered is the one this session's token
  // vouched for: other memberships are a mirror from older sign-ins that a
  // removal at Admetos never reaches.
  const workspaces = isAdmetosEnabled()
    ? ctx.workspaceRole
      ? [{ workspaceId: ctx.account.id, name: workspaceDisplayName(ctx.account), role: ctx.workspaceRole }]
      : []
    : await listUserWorkspaces(actor.id);
  const accounts = [
    {
      id: actor.id,
      label: [actor.firstName, actor.lastName].filter(Boolean).join(" ") || actor.email || "Personal",
      kind: "Personal account",
    },
    ...workspaces.map((w) => ({
      id: w.workspaceId,
      label: w.name,
      kind: w.role === "admin" ? "Workspace admin" : "Workspace member",
    })),
  ];

  const ticket = signConsentTicket({
    userId: actor.id,
    clientRowId: client.rowId,
    contextId: ctx.account.id,
    decisionId: randomUUID(),
    ...(client.document ? { documentId: client.clientId } : {}),
    redirectUri: redirectUri as string,
    scopes,
    codeChallenge: codeChallenge as string,
    ...(state ? { state } : {}),
    ...(resource ? { resource } : {}),
  });

  return (
    <Shell>
      <p className="twenty-label">Connect application</p>
      <h1 className="mt-1 text-xl font-semibold leading-snug wrap-anywhere text-foreground">
        Connect <bdi>{client.name}</bdi> to Scalar
      </h1>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border-y border-border py-3 text-sm">
        <dt className="text-muted-foreground">Client</dt>
        <dd className="wrap-anywhere text-right">
          {client.document ? new URL(client.clientId).host : "Self-registered app"}
        </dd>
        <dt className="text-muted-foreground">Return to</dt>
        <dd className="wrap-anywhere text-right">{new URL(redirectUri as string).host}</dd>
      </dl>
      <p className="mt-3 text-sm text-muted-foreground wrap-anywhere">
        Signed in as {actor.email || actor.firstName || "your Scalar account"}.
      </p>

      <form action="/oauth/authorize/decide" method="post" className="mt-5 space-y-5">
        <input type="hidden" name="ticket" value={ticket} />

        <div>
          <p className="text-sm font-medium text-foreground">Requested permissions</p>
          <ul className="mt-2 divide-y divide-border rounded-[8px] border border-border">
            {scopes.map((scope) => (
              <li
                key={scope}
                className="flex items-start justify-between gap-3 px-3 py-2 text-sm leading-relaxed text-foreground"
              >
                <span>{SCOPE_DESCRIPTIONS[scope] ?? scope}</span>
                <span className="mt-0.5 shrink-0 font-mono text-xs text-muted-foreground">{scope}</span>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <p className="text-sm font-medium text-foreground">
            {accounts.length > 1 ? "Which account are you sharing?" : "Account"}
          </p>
          {accounts.length > 1 ? (
            <div className="mt-2 divide-y divide-border overflow-hidden rounded-[8px] border border-border wrap-anywhere">
              {accounts.map((account, index) => (
                <label
                  key={account.id}
                  className="flex cursor-pointer items-start gap-2.5 px-3 py-2 text-sm transition-colors hover:bg-accent has-checked:bg-accent"
                >
                  <input
                    type="radio"
                    name="accountId"
                    value={account.id}
                    defaultChecked={index === 0}
                    className="mt-1 accent-primary"
                    required
                  />
                  <span>
                    <span className="block text-foreground">{account.label}</span>
                    <span className="block text-xs text-muted-foreground">{account.kind}</span>
                  </span>
                </label>
              ))}
            </div>
          ) : (
            <div className="mt-2 rounded-[8px] border border-border px-3 py-2 text-sm">
              <input type="hidden" name="accountId" value={accounts[0].id} />
              <span className="block text-foreground">{accounts[0].label}</span>
              <span className="block text-xs text-muted-foreground">{accounts[0].kind}</span>
            </div>
          )}
        </div>

        <p className="text-xs leading-relaxed text-muted-foreground">
          {client.refresh === false
            ? "Access expires in one hour."
            : "This app can renew access. Disconnect it in Settings under Agent."}{" "}
          Approve only if you trust the app and its return address.
        </p>

        <div className="flex gap-2">
          <Button type="submit" name="decision" value="approve" className="flex-1">
            Approve
          </Button>
          <Button type="submit" name="decision" value="deny" variant="outline" className="flex-1">
            Deny
          </Button>
        </div>
      </form>
    </Shell>
  );
}
