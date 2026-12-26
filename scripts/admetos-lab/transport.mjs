// Only loaded by verify.mjs in its disposable app process. The lab routes
// requests for Accounts, bus and Research to the corresponding local handlers.
if (!process.env.SCALAR_LAB_DB || !process.env.SCALAR_LAB_ROUTER) throw new Error("Lab required");
const router = new URL(process.env.SCALAR_LAB_ROUTER);
if (router.hostname !== "127.0.0.1") throw new Error("Local lab required");
const raw = globalThis.fetch.bind(globalThis);
const services = new Map([
  [process.env.ADMETOS_ISSUER, "/accounts"],
  [process.env.ADMETOS_EVENTS_URL, "/events"],
  [process.env.RESEARCH_URL, "/research"],
  ["https://collector.test", "/collector"],
]);
globalThis.fetch = async (input, init) => {
  const req = new Request(input, init);
  const url = new URL(req.url);
  const service = services.get(url.origin);
  if (!service) throw new Error("No external connections in the Admetos lab");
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
