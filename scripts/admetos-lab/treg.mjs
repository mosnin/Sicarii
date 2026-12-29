// Use the real Admetos Research transport and its routing headers. Only the
// upstream responses are fixtures. No network, real contacts or provider key.
import assert from "node:assert/strict";
import { tregCatalog } from "../../../apps/research/src/catalog.js";

const prices = new Map([
  ["treg.people.enrich", 855],
  ["treg.people.search", 0],
  ["treg.companies.search", 0],
  ["treg.companies.enrich", 740],
  ["treg.people.email.find", 990],
  ["treg.people.email.verify", 750],
]);
const person = (name) => ({
  full_name: name,
  company_domain: "acme.test",
  title: "Director",
  work_email: name.split(" ")[0].toLowerCase() + "@acme.test",
});
function result(id, args) {
  if (id === "treg.people.enrich") {
    assert.equal(args.domain, "acme.test");
    assert.ok(["Alex Green", "Jules Green"].includes(args.full_name));
    return { output: person(args.full_name), cost: 800 };
  }
  if (id === "treg.people.search") {
    assert.equal(args.company_domain, "acme.test");
    assert.ok(Number.isInteger(args.limit) && args.limit >= 1 && args.limit <= 20);
    return {
      output: {
        people: [
          person("Alex Green"),
          { ...person("Alex Green"), company_domain: "unrelated.test" },
          person("Jules Green"),
        ],
        count: 3,
      },
      cost: 0,
    };
  }
  const company = {
    name: "Acme",
    domain: "acme.test",
    industry: "Robotics",
    employees: "51-200",
    country: "US",
  };
  if (id === "treg.companies.search") {
    assert.ok(Number.isInteger(args.limit) && args.limit >= 1 && args.limit <= 20);
    return {
      output: {
        companies: [
          company,
          { name: "Acme" },
          { ...company, domain: "wrong.test", website: "https://acme.test" },
        ],
        count: 3,
      },
      cost: 0,
    };
  }
  if (id === "treg.companies.enrich") {
    assert.equal(args.domain, "acme.test");
    return { output: company, cost: 720 };
  }
  if (id === "treg.people.email.find") {
    assert.equal(args.domain, "acme.test");
    assert.equal(args.full_name, "Jordan Green");
    return {
      output: {
        first_name: "Jordan",
        last_name: "Green",
        email: "jordan@acme.test",
        confidence: 0.98,
        verified: true,
      },
      cost: 940,
    };
  }
  if (id === "treg.people.email.verify") {
    assert.equal(args.email, "jordan@acme.test");
    return { output: { valid: true, status: "valid", score: 96 }, cost: 700 };
  }
  throw new Error("Unexpected Treg operation");
}

export function localCatalog() {
  const calls = [];
  const keys = new Set();
  const catalog = tregCatalog({
    token: "synthetic-lab-only",
    fetch: async (url, init) => {
      const endpoint = new URL(url);
      assert.equal(endpoint.origin, "https://treg.to");
      assert.equal(init.redirect, "manual");
      const id = endpoint.pathname.split("/").at(-1);
      assert.ok(prices.has(id));
      const headers = new Headers(init.headers);
      if (endpoint.pathname === "/catalog/endpoints/" + id) {
        assert.equal(init.method ?? "GET", "GET");
        assert.ok(!headers.has("x-treg-token"));
        return Response.json({
          endpoint: {
            id,
            name: "Work lookup",
            kind: "routed",
            scope: "",
            method: "POST",
            cost: { usd: prices.get(id) / 1e6 },
            async: null,
          },
        });
      }
      assert.equal(endpoint.pathname, "/call/" + id);
      assert.equal(init.method, "POST");
      assert.equal(headers.get("x-treg-token"), "synthetic-lab-only");
      assert.ok(!headers.has("x-treg-end-user"));
      const meta = headers.get("x-treg-meta") ?? "";
      const org = /\borg=(org_\w+)/.exec(meta)?.[1];
      assert.ok(org);
      assert.match(meta, /\bapp=scalar(?:,|$)/);
      const agentId = /\bagent=(agt_\w+)/.exec(meta)?.[1] ?? null;
      const key = headers.get("idempotency-key");
      assert.ok(key && !keys.has(key));
      keys.add(key);
      const max = headers.get("x-treg-route-max-cost");
      assert.match(max, /^0\.\d{6}$/);
      const ceilingMicros = Number(max.slice(2));
      assert.ok(ceilingMicros > 0 && ceilingMicros <= 250000);
      const { output, cost } = result(id, JSON.parse(init.body));
      assert.ok(cost <= ceilingMicros);
      calls.push({ id, ceilingMicros, meta: { org, agentId } });
      return Response.json(
        {
          output,
          raw: { people: [person("Private Decoy")], internal: "hidden-upstream" },
          _treg: { provider: "lab" },
        },
        { headers: { "x-treg-call-id": "call_lab_" + calls.length, "x-treg-cost-micro": String(cost) } },
      );
    },
  });
  return { ...catalog, calls };
}
