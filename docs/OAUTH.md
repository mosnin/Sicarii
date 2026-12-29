# OAuth 2.1 at Scalar

Release candidate reviewed on 29 December 2026. Use the [installation checks](operations/connections.md) to verify the deployment you are connecting to.

Admetos Accounts authenticates the person and confirms workspace membership. Scalar issues scoped credentials to external applications after a person approves an account, the client and its permissions. The separate Admetos MCP gateway enforces its own workspace policies, approval and spend controls. Registering a direct client grants no gateway privileges.

Everything lives under `/oauth/*`. Discovery is at the standard well known
paths, so a client that speaks RFC 8414 needs nothing but the origin.

---

## Endpoints

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/.well-known/oauth-authorization-server` | RFC 8414 metadata. Rewritten to `/oauth/metadata/authorization-server`. |
| `GET` | `/.well-known/oauth-protected-resource` | RFC 9728 metadata for the MCP resource. Rewritten to `/oauth/metadata/protected-resource`. |
| `GET` | `/oauth/authorize` | The consent screen. A page, not an API. |
| `POST` | `/oauth/authorize/decide` | Where the consent screen posts approve or deny. Not called directly. |
| `POST` | `/oauth/token` | `authorization_code` and `refresh_token` grants. Form encoded. |
| `POST` | `/oauth/revoke` | RFC 7009 revocation. Form encoded. Always 200. |
| `GET` | `/oauth/userinfo` | OIDC style claims for the bearer's subject. |
| `POST` | `/oauth/register` | RFC 7591 dynamic client registration for public PKCE clients. |

### `GET /oauth/authorize`

Query parameters:

| Parameter | Value |
| --- | --- |
| `response_type` | `code` (the only supported value) |
| `client_id` | a registered ID or the URL of the public client metadata document |
| `redirect_uri` | must match a registered URI byte for byte |
| `scope` | space separated, see below |
| `state` | opaque, echoed back unchanged |
| `code_challenge` | base64url SHA-256 of the verifier |
| `code_challenge_method` | `S256`. `plain` is refused. |
| `resource` | optional RFC 8707 indicator, bound to the code when sent |

Behaviour:

- A signed out visitor is sent to `/sign-in` and comes back to the same URL with
  its query intact, so the authorization request survives the login.
- An unknown `client_id` or an unregistered `redirect_uri` renders an error page.
  Nothing is ever redirected to an address the client did not register, and there
  is no fallback to a default URI.
- Protocol errors found after the redirect URI is trusted (a bad
  `response_type`, a missing challenge, `code_challenge_method=plain`, a scope
  the client may not have) go back to the client as `error` plus `state`.
- The screen names the client, lists each scope in plain words, and lets the
  person choose which account they are exposing: their personal account, or a
  workspace identified by the active Admetos session. The grant is bound to that choice.
- Approving posts an HMAC signed consent ticket back to
  `/oauth/authorize/decide`, which mints the code server side. The ticket pins
  every parameter and the human it was rendered for, so a cross site POST cannot
  approve a grant on a signed in person's behalf.
- Denying redirects with `error=access_denied` and `state`.
- The code is single use, lives ten minutes, and is bound to the client, the
  redirect URI, the PKCE challenge, the resource and the chosen account.

### `POST /oauth/token`

`application/x-www-form-urlencoded`.

```
grant_type=authorization_code
code=<the code>
code_verifier=<43..128 characters>
client_id=<client id>
redirect_uri=<the same URI, byte for byte>
resource=<the same resource, when one was sent>
```

```
grant_type=refresh_token
refresh_token=<the token>
client_id=<client id>
```

Success is 200 with:

```json
{
  "access_token": "sco_at_...",
  "token_type": "Bearer",
  "expires_in": 3600,
  "refresh_token": "sco_rt_...",
  "scope": "openid profile crm:read"
}
```

Access tokens expire in one hour. A renewable client also receives a refresh token that expires in 30 days. Each successful refresh rotates it. An app registered for authorization codes alone receives no refresh token.

**Replaying a code or refresh token returns HTTP 400 and stops access.**

- An authorization code presented twice revokes the whole grant, which kills
  every token it issued:

```json
{
  "error": "invalid_grant",
  "error_description": "Authorization code replay detected; the grant has been revoked",
  "grant_revoked": true,
  "recovery_status": "authorization_code_replay_revoked",
  "scope": "openid profile crm:read"
}
```

- A rotated refresh token presented again revokes the whole rotation family,
  including the successor the legitimate client is holding, so a thief and the
  real client cannot share a line:

```json
{
  "error": "invalid_grant",
  "error_description": "Refresh token replay detected; the token family has been revoked",
  "grant_revoked": true,
  "recovery_status": "refresh_token_replay_revoked",
  "scope": "openid profile crm:read"
}
```

`error` and `error_description` are the standard RFC 6749 members; the other
three are extras a client may use to prove to itself that the leaked credential
is dead and to record what the revoked grant had held. Any other 400 is an
ordinary failure.

### `POST /oauth/revoke`

`client_id` and `token`, form encoded. Revokes the token and everything issued
alongside it, and answers **200 with an empty body** whether or not the token
existed, per RFC 7009. An unknown token is never an oracle, and a disconnect
never fails because it already happened. A revocation presented by a client the
token was not issued to is ignored, and still answers 200.

### `GET /oauth/userinfo`

`Authorization: Bearer <access token>`. Requires `openid` or `profile`; a valid
token holding neither gets 403 `insufficient_scope`. A missing, expired or
revoked token gets 401 with a `WWW-Authenticate` header.

```json
{
  "sub": "6f1c...",
  "name": "Ana Ruiz",
  "given_name": "Ana",
  "family_name": "Ruiz",
  "picture": "https://img.clerk.com/...",
  "updated_at": 1756852800,
  "email": "ana@example.com",
  "workspace": { "id": "9b2e...", "name": "Ruiz Dental", "type": "workspace", "role": "admin" },
  "org_id": "9b2e...",
  "org_name": "Ruiz Dental",
  "scope": "openid profile email",
  "client_id": "sco_cid_..."
}
```

- `sub` is the stable Scalar `users.id` of the person who approved access. Keep it as the reference when their email changes.
- `email` is present only with the `email` scope; the profile claims only with
  `profile`.
- `workspace` is a Scalar claim, not a standard one. It names the account the
  token actually reads, which for a team member is the shared workspace row
  rather than their personal one, plus their role in it. `type` is `personal` or
  `workspace`.
- `org_id` and `org_name` repeat the workspace's id and name flat, for agent
  clients (Cadre among them) that read `{ sub, org_id, org_name }`. They are
  present only when the token is bound to a team workspace; a personal token
  omits both, which such a client reads as "choose a workspace".

Scalar does not issue `id_token`s, so there is no `jwks_uri` and this is not a
full OpenID Connect provider. `openid` here means "may call userinfo". The
authorization server metadata is also served at
`/.well-known/openid-configuration`, because MCP clients read either discovery
path (Admetos ADR 0058); it is the same document.

---

## Scopes

| Scope | What it grants |
| --- | --- |
| `openid` | Confirm which Scalar account you are |
| `profile` | See your name, picture and workspace |
| `email` | See your email address |
| `crm:read` | Read your contacts, companies, activities and pipelines |
| `crm:write` | Create and update records in your CRM |
| `mcp` | Run Scalar's agent tools on your behalf, over `/api/mcp/mcp` |

Outside MCP, default authorization scopes are `openid profile crm:read` narrowed to the registered ceiling. For direct MCP, request `scope=mcp` and use the exact resource URL from discovery, including `/api/mcp/mcp`. A client registered without a list of scopes can ask for `mcp` later. A client that limits registration to a smaller set must stay inside it. An empty ceiling grants no access.

## Connect a client using a public metadata document

Discover `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server` on the same approved Scalar origin. Check for `client_id_metadata_document_supported` and `token_endpoint_auth_methods_supported` containing `none`. Only a public authorization-code flow with PKCE S256 is available. Send a fresh verifier, challenge and state for each attempt. Do not send a client secret, Basic authorization or a client assertion.

A client can use the URL of its JSON registration as `client_id`. The document needs a canonical public HTTPS address on port 443 with a path. The address must have no query, fragment or credentials. An example for a hosted editor follows.

```json
{
  "client_id": "https://editor.example.org/oauth/client.json",
  "client_name": "Example editor",
  "redirect_uris": ["https://editor.example.org/return"],
  "response_types": ["code"],
  "grant_types": ["authorization_code", "refresh_token"],
  "token_endpoint_auth_method": "none"
}
```

- Clients use the same origin for callbacks. Installed apps can register an exact HTTP loopback address with a numeric host and an explicit port. For `https://chatgpt.com/oauth/client.json` the only accepted callback is `https://chatgpt.com/connector_platform_oauth_redirect`. A document that advertises several authentication methods must include `none`. Scalar never downloads a client's signing keys.
- The user must be signed in before Scalar fetches a client document. Per actor, at most 30 attempts are allowed per five minutes. The fetch has a five-second deadline and a 5 KiB JSON limit. It pins the resolved public IP, verifies the hostname over TLS and follows no redirects. Freshness is capped at five minutes. An expired document requires successful revalidation.
- A named client gets only `mcp`. It has no saved registration until someone approves. Each grant retains the reviewed name and a digest of the exact callback set, renewal choice and client identity. Changing those terms requires fresh approval. An existing one-hour grant cannot become renewable when another connection is approved.
- `POST /oauth/token` requires each parameter exactly once. Redirect callbacks return the issuer in `iss`. Compare it to the issuer from discovery and confirm that `state` belongs to the current attempt.

## Review or disconnect an app

Open **Settings > Agent > Connected apps**. Choose **Workspace** for connections to your active workspace or **Personal** for your own account. Admins can also manage connections approved by teammates in that workspace. Expand **Permissions and expiry** to check the scopes, registration method, approval time and renewal deadline. Confirm the app and return host before disconnecting.

Disconnecting ends that single approval, consumes any unredeemed codes, invalidates tokens and puts work delegated through the grant on hold. Check the work history before releasing a hold. A provider may already have acted. Other approvals, API keys and the Admetos installation keep their own access. An admin who needs to pause all agent calls should use the workspace Agent access switch.

The settings requests use the signed Admetos session with the rendered workspace marker. API keys, agent tokens and connector access tokens cannot administer grants. The UI requests ten active or pending approvals at a time. OAuth telemetry records operation, timing and outcome without ticket contents, callback data or account names.

---

## What happens when access changes

- A removed Admetos installation pauses direct workspace approval, code exchange, refresh and access. The workspace retains its members and records. A different issuer cannot operate its grants. If the same installation is restored, check existing approvals before resuming held work. Expired credentials still expire.
- Removing a member revokes that person's workspace grants. An erasure also revokes their personal approvals. Deleting an organization revokes its workspace grants. Reinstating a membership cannot restore revoked grants.
- The metadata lookup finishes before the database transaction. Scalar then checks the installation, member, client, grant and expiry again. Spending the prior credential and saving its successors commit together. A failed commit leaves the prior credential unspent. A replay after a committed exchange revokes the family. If the client lost a successful response, reconnect.
- Each direct request reads the current token, grant, registration, membership, identity and installation in one indexed PostgreSQL statement. The activity time updates at most once a minute. It is an approximate usage indicator. Decisions always use current state.

To repeat the role-change and concurrency check, run `pnpm db:rehearse --suite`. The [connector tests](../tests/connector-postgres.test.ts) exercise a failure at commit, a disconnect during network discovery, concurrent renewal, erasure and an installation pause. The timing comparison uses 16 simultaneous reads and alternates the order of the two implementations. The release check asserts one statement and correct authorization for all 1,920 reads per implementation. Latencies depend on the connection pool, data and host.

## Security properties

- **PKCE S256 is mandatory.** `plain` is refused at the authorize endpoint. The
  verifier is checked with a constant-time compare over the raw digests, so a
  wrong verifier leaks nothing through response timing.
- **Every authorization response names the issuer** in `iss` (RFC 9207),
  codes and errors alike, and the metadata advertises
  `authorization_response_iss_parameter_supported`. ChatGPT uses its stable
  callback only when both hold.
- **Redirect URIs match byte for byte** at authorize and again at token. No
  prefix matching, no trailing slash tolerance, no default fallback.
- **Codes are single use for ten minutes**, consumed by a guarded update, so two
  simultaneous exchanges cannot both win and the loser is treated as the replay
  it is.
- **Refresh tokens rotate on every use**, and replaying a rotated one revokes
  the family.
- **Nothing is stored raw.** Codes, access tokens and refresh tokens are written
  down only as SHA-256 hashes, the same posture as `ApiKey.hashedKey`. A dump of
  the database yields nothing a client could present.
- **Consent cannot be forged.** The decision endpoint mints nothing without a
  valid HMAC ticket belonging to the current session, and the account being
  exposed is re-checked against `TeamMember` before the grant is written.
- **A workspace grant ends with the membership.** Code exchange, refresh and
  every token lookup check that the person still has a `TeamMember` row in the
  workspace the grant reads. A missing membership revokes the grant with reason `membership_ended` and its tokens stop working.
- The token, revoke and register endpoints are rate limited per IP.

---

## Storage

Four tables, in `prisma/schema.prisma`:

| Model | Table | Holds |
| --- | --- | --- |
| `OauthClient` | `oauth_clients` | client id, display name, registered redirect URIs, allowed scopes |
| `OauthGrant` | `oauth_grants` | one person's approval of one client for one account, plus revocation state |
| `OauthAuthCode` | `oauth_auth_codes` | the code hash, challenge, bound redirect URI and resource, expiry, consumption |
| `OauthToken` | `oauth_tokens` | access and refresh token hashes, rotation family, expiry, rotation and revocation |

A build does not modify the database. Apply the reviewed [storage upgrade](operations/migration.md) before rolling out this code. Verify `oauth_grants.reviewedName`, `documentRevision`, `revokedBy` and the two indexes for account and personal grant lists. Older grants keep their token families. The new columns are nullable.

---

## Environment variables

| Variable | Required | What it is for |
| --- | --- | --- |
| `OAUTH_CONSENT_SECRET` | yes | Signs short-lived consent tickets. Use 32 independent random bytes or more. |
| `MCP_OAUTH_SECRET` | yes | Validates older signed registration IDs. Preserve the existing value on upgrades. Use a separate value on isolated rehearsals. |
| `ADMETOS_ISSUER`, `ADMETOS_CLIENT_ID`, `ADMETOS_CLIENT_SECRET` | yes | [Admetos sign-in](admetos.md) for the reviewed site and callback. |
| `NEXT_PUBLIC_APP_URL` | yes | The exact public origin used for the resource and redirect URLs. |
| `POSTGRES_PRISMA_URL` | yes | Pooled runtime database for clients, approvals and hashed tokens. |
| `SCALAR_RATE_LIMIT_BACKEND` | yes | [Shared quotas](operations/rate-limits.md) across application instances. |

Run `pnpm run doctor --profile=gateway` before rollout. Keep each deployment’s keys in its own secret store.

---

## Registering a client

For a dynamic registration, send a request like this to the approved site.

```bash
curl -sX POST https://www.tryscalar.xyz/oauth/register \
  -H 'content-type: application/json' \
  -d '{
        "client_name": "Acme Agent",
        "redirect_uris": ["https://acme.example.com/oauth/callback"],
        "scope": "openid profile crm:read"
      }'
```

The response carries the `client_id`. There is no client secret: these are
public clients, and PKCE is what secures the exchange. Redirect URIs must be
`https`, or `http` on `localhost`, `127.0.0.1` or `[::1]` for local development. At most
ten per client, and each is matched byte for byte later, so register the exact
string the client will send.

Registering grants nothing on its own. A client cannot read a byte until a
person approves it on the consent screen.

Or seed a row directly, which is the right move for a partner whose name and
scopes you want to control:

```ts
import { registerClient } from "@/lib/oauth-server";

await registerClient({
  name: "Acme Agent",
  redirectUris: ["https://acme.example.com/oauth/callback"],
  scopes: ["openid", "profile", "crm:read"],
});
```

To take a client out of service, set `disabledAt` on its `oauth_clients` row:
`resolveClient` then refuses it, and no new code or token is issued. Existing
grants are revoked one at a time through `/oauth/revoke`.

---

## The older `/api/oauth/*` layer (removed 2026-12-17)

Before this server there was a stateless one under `/api/oauth/*`: signed JWT
codes and tokens, and a signed `client_id` that carried its redirect URIs inside
it. Its authorize endpoint issued a code to any signed-in visitor with no
consent screen, and anonymous registration accepted any redirect URI, so one
link could hand an attacker a token over someone's CRM. The routes are deleted
and `/api/mcp` no longer accepts the tokens they signed; a connector that used
them signs in again here and sees the consent screen.

One bridge remains: a legacy signed `client_id` presented at `/oauth/authorize`
is verified and materialised as a real `oauth_clients` row the first time it
shows up, with the redirect URIs that were signed into it. Only ids this
deployment signed can verify, so this cannot be used to plant a client, and the
person still decides on the consent screen. `tests/oauth-legacy-removed.test.ts`
holds the removal in place.

---

## Tests

`tests/oauth-server.test.ts` (`pnpm test`) covers the properties above against
an in-memory Prisma: PKCE mismatch refused, plain-style challenge refused, code
replay revoking the grant, rotation, refresh replay revoking the family,
`redirect_uri` mismatch refused, revocation idempotence, userinfo refusing a
missing, unknown, revoked or under-scoped token, the consent ticket refusing
forgery, tampering and expiry, and a workspace grant stopping once its person
leaves the workspace.
