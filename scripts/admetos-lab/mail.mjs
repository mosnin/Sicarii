// Provider contracts for reserved .test domains. Never forward a request.
import assert from "node:assert/strict";

export function localMail() {
  const purchased = "northwind-sales.test",
    owned = "northwind.test";
  const state = { orders: 0, checks: 0, inboxes: 0, sent: 0, rejected: 0 };
  const addresses = new Map();
  let verified = false;
  function registrar(path, init) {
    const base = "/registrar/client/v4/accounts/lab/registrar/";
    assert.ok(path.startsWith(base));
    assert.equal(init.headers.get("authorization"), "Bearer test-registrar");
    const route = path.slice(base.length);
    const ok = (result, status = 200) => Response.json({ success: true, result }, { status });
    if (route === "domain-check" && init.method === "POST") {
      assert.deepEqual(JSON.parse(init.body), { domains: [purchased] });
      return ok({
        domains: [
          {
            name: purchased,
            tier: "standard",
            registrable: true,
            pricing: { currency: "USD", registration_cost: "8.57" },
          },
        ],
      });
    }
    if (route === "registrations" && init.method === "POST") {
      assert.equal(init.headers.get("prefer"), "respond-async");
      assert.deepEqual(JSON.parse(init.body), {
        domain_name: purchased,
        years: 1,
        auto_renew: false,
        privacy_mode: "redaction",
        acknowledgements: { fees: { registration_fee: 8.57, currency: "USD" } },
      });
      assert.equal(++state.orders, 1);
      return ok({ state: "pending", completed: false, context: { domain_name: purchased } }, 202);
    }
    assert.equal(route, "registrations/" + purchased + "/registration-status");
    assert.equal(init.method, "GET");
    state.checks++;
    return ok({
      state: "succeeded",
      completed: true,
      context: {
        domain_name: purchased,
        registration: {
          domain_name: purchased,
          auto_renew: false,
          status: "active",
          expires_at: new Date(Date.now() + 31536000000).toISOString(),
        },
      },
    });
  }
  function inbox(path, init) {
    assert.equal(init.headers.get("authorization"), "Bearer fixture-mailbox");
    const target = decodeURIComponent(path.replace(/^\/inbox\/v0\//, ""));
    if (target.includes("messages/")) {
      state.sent++;
      throw new Error("Mail must stay paused during provisioning");
    }
    if (target === "inboxes" && init.method === "POST") {
      const { client_id, domain, username } = JSON.parse(init.body);
      assert.ok(client_id);
      assert.ok(domain === owned || (domain === purchased && verified));
      const email = username + "@" + domain;
      assert.ok(!addresses.has(email));
      const receipt = { inbox_id: email, email, client_id, status: "active" };
      addresses.set(email, receipt);
      state.inboxes++;
      return Response.json(receipt, { status: 201 });
    }
    if (target.startsWith("inboxes/") && init.method === "GET") {
      const box = addresses.get(target.slice(8));
      assert.ok(box);
      return Response.json(box);
    }
    if (target === "domains/purchased/verify" && init.method === "POST") {
      verified = true;
      return new Response(null, { status: 204 });
    }
    const domain =
      target === "domains"
        ? JSON.parse(init.body).domain
        : target === "domains/owned"
          ? owned
          : target === "domains/purchased"
            ? purchased
            : undefined;
    assert.ok(domain === owned || domain === purchased);
    if (target === "domains") {
      const body = JSON.parse(init.body);
      assert.equal(body.tracking_enabled, false);
      assert.ok(body.feedback_enabled && body.inbound_enabled);
    }
    const active = domain === owned || verified;
    const dns = (type, name, value, priority) => ({
      type,
      name,
      value,
      priority,
      status: active ? "VALID" : "MISSING",
    });
    return Response.json({
      domain,
      domain_id: domain === owned ? "owned" : "purchased",
      inbound_enabled: true,
      feedback_enabled: true,
      status: active ? "VERIFIED" : "PENDING",
      records: [
        dns("MX", domain, "inbound.mail.example.test", 10),
        dns(
          "CNAME",
          "selector._domainkey." + domain,
          "dkim1." + domain + ".keys.transactional.email.example.test",
        ),
        dns("TXT", "send." + domain, "v=spf1 include:mail.example.test -all"),
        dns("TXT", "_dmarc." + domain, "v=DMARC1; p=none; rua=mailto:reports@" + domain),
      ],
    });
  }
  return {
    state,
    request(path, init) {
      try {
        return path.startsWith("/registrar/") ? registrar(path, init) : inbox(path, init);
      } catch {
        state.rejected++;
        return Response.json({}, { status: 400 });
      }
    },
  };
}
