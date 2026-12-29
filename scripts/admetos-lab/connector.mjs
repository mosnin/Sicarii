// Lab-only connector. All requests pass through the disposable Next server.
// No code, ticket or token is sent to the callback or included in reports.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";

const client_id = "https://chatgpt.com/oauth/client.json";
const redirect_uri = "https://chatgpt.com/connector_platform_oauth_redirect";
const rpcPath = "/api/mcp/mcp";
export function consentPath(challenge, resource) {
  return (
    "/oauth/authorize?" +
    new URLSearchParams({
      client_id,
      redirect_uri,
      response_type: "code",
      state: "lab-connector",
      scope: "mcp",
      ...(resource ? { resource } : {}),
      code_challenge_method: "S256",
      code_challenge: challenge,
    })
  );
}

export async function directConnector(app, session, homepage, retain) {
  const resource = homepage + rpcPath;
  const code_verifier = randomBytes(48).toString("base64url");
  const pkce = createHash("sha256").update(code_verifier).digest("base64url");
  const consent = async () => {
    const response = await app.call(consentPath(pkce, resource), { headers: { cookie: session } });
    assert.equal(response.status, 200, "Consent did not render");
    const html = await response.text();
    const inputs = [...html.matchAll(/<input\b[^>]+>/g)].map((m) => m[0]);
    const field = (name) =>
      inputs
        .filter((tag) => tag.includes('name="' + name + '"'))
        .map((tag) => tag.match(/value="([^"]+)"/)?.[1])
        .filter(Boolean);
    const ticket = field("ticket")[0];
    const accounts = field("accountId");
    assert.ok(ticket && accounts.length === 2, "Signed consent requires both accounts");
    return { ticket, accountId: retain === "personal" ? accounts[0] : accounts.at(-1) };
  };
  const form = (path, data, headers = {}) =>
    app.call(path, {
      method: "POST",
      headers: { ...headers, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(data),
    });
  const decide = (fields, decision) =>
    form(
      "/oauth/authorize/decide",
      { ...fields, decision },
      {
        cookie: session,
        origin: homepage,
      },
    );
  const callback = (response) => {
    assert.equal(response.status, 303);
    const url = new URL(response.headers.get("location"));
    assert.equal(url.origin + url.pathname, redirect_uri);
    assert.equal(url.searchParams.get("state"), "lab-connector");
    assert.ok(url.searchParams.get("iss"), "An issuer is required");
    return url.searchParams;
  };
  const denied = callback(await decide(await consent(), "deny"));
  assert.ok(denied.get("error") === "access_denied" && !denied.has("code"));
  const fields = await consent();
  const pair = await Promise.all([decide(fields, "approve"), decide(fields, "approve")]);
  assert.deepEqual(pair.map((r) => r.status).sort(), [303, 409], "Approval must be single use");
  const code = callback(pair.find((r) => r.status === 303)).get("code");
  assert.ok(code);
  const data = { client_id, code, redirect_uri, code_verifier, resource, grant_type: "authorization_code" };
  const invalid = await form("/oauth/token", { ...data, client_assertion: "unsupported" });
  assert.equal(invalid.status, 400);
  const exchange = async (body) => {
    const r = await form("/oauth/token", body);
    assert.equal(r.status, 200, "Connector exchange failed");
    assert.equal(r.headers.get("cache-control"), "no-store");
    const tokens = await r.json();
    assert.ok(tokens.scope === "mcp" && tokens.access_token && tokens.refresh_token);
    return tokens;
  };
  const list = async (bearer, expected = 200) => {
    const response = await app.call(rpcPath, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: "Bearer " + bearer,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    assert.equal(response.status, expected, "MCP access status");
    const raw = await response.text();
    if (expected !== 200) return;
    const json = raw.trimStart().startsWith("{")
      ? raw
      : raw
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trim())
          .join("");
    const tools = JSON.parse(json).result?.tools;
    assert.ok(
      tools?.some((tool) => tool.name === "sales_guide"),
      "The connector can discover sales tools",
    );
    return tools.length;
  };
  const initial = await exchange(data);
  const tools = await list(initial.access_token);
  const current = await exchange({
    client_id,
    resource,
    refresh_token: initial.refresh_token,
    grant_type: "refresh_token",
  });
  assert.ok(current.access_token !== initial.access_token && current.refresh_token !== initial.refresh_token);
  assert.equal(await list(current.access_token), tools);
  if (retain)
    return async (active = false) => {
      if (active) {
        assert.equal(await list(current.access_token), tools);
        assert.equal((await form("/oauth/revoke", { client_id, token: current.refresh_token })).status, 200);
      }
      await list(current.access_token, 401);
      await list(initial.access_token, 401);
    };
  assert.equal((await form("/oauth/revoke", { client_id, token: current.refresh_token })).status, 200);
  await list(current.access_token, 401);
  await list(initial.access_token, 401);
  return { tools, denied: true, singleApproval: true, rotated: true, disconnected: true };
}
