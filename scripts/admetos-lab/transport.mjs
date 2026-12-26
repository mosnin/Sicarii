// Only loaded by verify.mjs in its disposable app process. The lab routes
// requests for Accounts, bus, Research and simulated providers to local handlers.
import pg from "pg";
if (!process.env.SCALAR_LAB_DB || !process.env.SCALAR_LAB_ROUTER) throw new Error("Lab required");
const router = new URL(process.env.SCALAR_LAB_ROUTER);
if (router.hostname !== "127.0.0.1") throw new Error("Local lab required");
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
