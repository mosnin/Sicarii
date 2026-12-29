// Only loaded by verify.mjs in its disposable app process. The lab routes
// requests for Accounts, bus, Research and simulated providers to local handlers.
import pg from "pg";
import https from "node:https";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
if (!process.env.SCALAR_LAB_DB || !process.env.SCALAR_LAB_ROUTER) throw new Error("Lab required");
const router = new URL(process.env.SCALAR_LAB_ROUTER);
if (router.hostname !== "127.0.0.1") throw new Error("Local lab required");
// Client discovery deliberately uses a separate TLS socket in production.
// In this disposable process supply the same public document shape without
// contacting a real connector or trusting a user-controlled network target.
https.request = (url, options, onResponse) => {
  const call = new EventEmitter();
  call.end = () => queueMicrotask(() => {
    if (!(url instanceof URL) || url.href !== "https://chatgpt.com/oauth/client.json" ||
        options.method !== "GET" || options.headers.authorization || options.headers.cookie) {
      call.emit("error",new Error("Unrecognized metadata request in the local lab"));
      return;
    }
    const payload = Buffer.from(JSON.stringify({
      client_id: url.href,
      client_name:"ChatGPT",
      redirect_uris:["https://chatgpt.com/connector_platform_oauth_redirect"],
      token_endpoint_auth_method:"private_key_jwt",
      token_endpoint_auth_methods_supported:["none","private_key_jwt"],
      response_types:["code"],
      grant_types:["authorization_code","refresh_token","urn:ietf:params:oauth:grant-type:jwt-bearer"],
      jwks_uri:"https://chatgpt.com/oauth/jwks.json",
    }));
    onResponse(Object.assign(Readable.from([payload]),{
      statusCode:200,headers:{"content-type":"application/json","cache-control":"no-store"}
    }));
  });
  return call;
};
syncBuiltinESMExports();

const raw = globalThis.fetch.bind(globalThis);
const services = new Map([
  [process.env.ADMETOS_ISSUER, "/accounts"],
  [process.env.ADMETOS_EVENTS_URL, "/events"],
  [process.env.RESEARCH_URL, "/research"],
  [process.env.ADMETOS_BILLING_URL,"/billing"],
  ["https://api.tavily.com","/web"],
  ["https://collector.test", "/collector"],
  ["https://api.cloudflare.com", "/registrar"],
  ["https://api.agentmail.to", "/inbox"],
]);
globalThis.fetch = async (input, init) => {
  const req = new Request(input, init);
  const url = new URL(req.url);
  const service = services.get(url.origin);
  if (!service) throw new Error("No external connections in the Admetos lab");
  // The first signed login generates a fresh Scalar workspace id. Only
  // bind the fake registrar to the lab org on this private Unix socket.
  if (service === "/collector" && process.env.SCALAR_LAB_ORG && !process.env.SCALAR_REGISTRAR_WORKSPACE) {
    const socket = process.env.SCALAR_LAB_DB;
    if (!socket?.startsWith("/")) throw new Error("Local lab socket required");
    const db = new pg.Client({ host: socket, port: 54213, database: "postgres", user: "scalar" });
    await db.connect();
    try {
      const { rows } = await db.query(
        'SELECT "workspaceId" FROM admetos_workspaces WHERE "orgId"=$1 AND issuer=$2',
        [process.env.SCALAR_LAB_ORG, process.env.ADMETOS_ISSUER],
      );
      if (rows.length === 1){
        process.env.SCALAR_REGISTRAR_WORKSPACE = rows[0].workspaceId;
        process.env.SCALAR_WALLET_IMPORTS=JSON.stringify([{
          userId:rows[0].workspaceId,issuer:process.env.ADMETOS_ISSUER,orgId:process.env.SCALAR_LAB_ORG,credits:200,
          validUntil:new Date(Date.now()+3600000).toISOString()
        }]);
      }
    } finally {
      await db.end();
    }
  }
  const headers = new Headers(req.headers);
  headers.delete("host");
  headers.delete("content-length");
  return raw(router.origin + service + url.pathname + url.search, {
    method: req.method,
    headers,
    body: req.body ? await req.arrayBuffer() : undefined,
    redirect: "manual",
    signal: req.signal,
  });
};
