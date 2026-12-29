// Only public endpoint descriptions. No token or query data. Keep fixtures
// and provider-specific payloads out of this report.
import assert from "node:assert/strict";
const routes = [
  ["people.search", ["company_domain", "title", "full_name", "limit"], ["people"]],
  ["people.enrich", ["domain", "full_name"], ["full_name", "company_domain", "title"]],
  [
    "companies.search",
    ["name", "industry", "country", "technology", "domain", "limit", "employees_min", "employees_max"],
    ["companies"],
  ],
  ["companies.enrich", ["domain"], ["name", "domain", "industry", "employees", "country"]],
  [
    "people.email.find",
    ["domain", "full_name"],
    ["email", "first_name", "last_name", "verified", "confidence"],
  ],
  ["people.email.verify", ["email"], ["valid", "status"]],
];
async function check([route, inputs, outputs]) {
  const id = "treg." + route;
  const response = await fetch("https://treg.to/catalog/endpoints/" + id, {
    method: "GET",
    redirect: "error",
    signal: AbortSignal.timeout(12000),
    headers: { accept: "application/json" },
  });
  assert.equal(response.status, 200, id + " unavailable");
  assert.match(response.headers.get("content-type") ?? "", /^application\/json/i);
  const { endpoint, routing } = await response.json();
  assert.equal(endpoint?.id, id);
  assert.equal(endpoint.kind, "routed", id + " is no longer routed");
  assert.equal(endpoint.method, "POST", id + " method changed");
  assert.ok(
    !endpoint.async && ["", "any_account", null, undefined].includes(endpoint.scope),
    id + " is not a synchronous read",
  );
  assert.match(endpoint.input.note, /\{output,\s*raw,\s*_treg\}/, id + " envelope changed");
  for (const key of inputs) assert.ok(Object.hasOwn(endpoint.input.body, key), id + " missing input " + key);
  for (const key of outputs)
    assert.ok(Object.hasOwn(routing.contract.output, key), id + " missing output " + key);
  const usd = endpoint.cost?.usd;
  assert.ok(
    Number.isFinite(usd) && usd >= 0 && Number.isSafeInteger(Math.ceil(usd * 1e6)),
    id + " missing price",
  );
  return { id, inputs: inputs.length, outputs: outputs.length, listedMicros: Math.ceil(usd * 1e6) };
}
const rows = [];
for (const route of routes) rows.push(await check(route));
console.log(JSON.stringify({ at: new Date().toISOString(), descriptions: rows, providerCalls: 0 }));
