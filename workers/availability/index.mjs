// Fixed, public contract checks. No user data, forwarding, cookies, or bearer tokens.
const origin = "https://www.tryscalar.xyz";
const checks = [
  ["homepage", "/", 200],
  ["health", "/api/health", 200],
  ["discovery", "/.well-known/oauth-protected-resource", 200],
  ["mcp_challenge", "/api/mcp/mcp", 401],
];

export async function measure(request = fetch) {
  return Promise.all(checks.map(async ([name,path,expected]) => {
    const start = Date.now();
    let status = 0, valid = false;
    try {
      const res = await request(origin + path, {
        redirect: "manual", signal: AbortSignal.timeout(6000),
        headers: {"User-Agent":"Scalar-Availability/1.0",Accept:path === "/" ? "text/html" : "application/json, text/event-stream"},
      });
      status = res.status;
      valid = status === expected;
      if (name === "mcp_challenge") valid &&= !!res.headers.get("www-authenticate");
      if (name === "discovery" && valid) valid = (await res.json()).resource === origin + "/api/mcp/mcp";
      else await res.body?.cancel();
    } catch { valid = false; }
    return {name,status,valid,elapsedMs:Date.now()-start};
  }));
}

export default {
  fetch() { return new Response(null,{status:404}); },
  async scheduled() {
    const checks = await measure();
    const ok = checks.every(c => c.valid);
    console.log(JSON.stringify({service:"scalar",event:"availability",ok,checks}));
    if (!ok) console.warn("Scalar public contract degraded");
  },
};
