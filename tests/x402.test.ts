import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  buildRequirements,
  cdpFacilitatorConfig,
  decodePaymentHeader,
  isX402Configured,
  paymentRequiredBody,
  paymentRef,
  settlePayment,
  topUpHint,
  verifyPayment,
  x402Network,
} from "@/lib/x402";
import { PLAN_USD } from "@/lib/credits";

const ORIGINAL = { ...process.env };

beforeEach(() => {
  delete process.env.X402_PAY_TO;
  delete process.env.X402_NETWORK;
  delete process.env.CDP_API_KEY_ID;
  delete process.env.CDP_API_KEY_SECRET;
  delete process.env.X402_ALLOW_TESTNET;
});

afterEach(() => {
  process.env = { ...ORIGINAL };
});

describe("isX402Configured", () => {
  it("is off without a pay-to wallet", () => {
    expect(isX402Configured()).toBe(false);
  });

  it("is on for testnet with just a wallet", () => {
    process.env.X402_PAY_TO = "0xabc";
    process.env.X402_NETWORK = "base-sepolia";
    expect(isX402Configured()).toBe(true);
  });

  it("refuses a testnet in production, where test USDC would buy real credits", () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env.X402_PAY_TO = "0xabc";
    process.env.X402_NETWORK = "base-sepolia";
    expect(isX402Configured()).toBe(false);
    expect(topUpHint()).toBeNull();
    vi.unstubAllEnvs();
  });

  it("takes a testnet in production only when X402_ALLOW_TESTNET says so", () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env.X402_PAY_TO = "0xabc";
    process.env.X402_NETWORK = "base-sepolia";
    process.env.X402_ALLOW_TESTNET = "1";
    expect(isX402Configured()).toBe(true);
    vi.unstubAllEnvs();
  });

  it("requires CDP credentials on mainnet", () => {
    process.env.X402_PAY_TO = "0xabc";
    process.env.X402_NETWORK = "base"; // mainnet
    expect(isX402Configured()).toBe(false);
    process.env.CDP_API_KEY_ID = "id";
    process.env.CDP_API_KEY_SECRET = "secret";
    expect(isX402Configured()).toBe(true);
  });

  it("defaults the network to base mainnet", () => {
    expect(x402Network()).toBe("base");
  });
});

describe("topUpHint", () => {
  it("is null when payments are off", () => {
    expect(topUpHint()).toBeNull();
  });

  it("points at the top-up endpoint when configured", () => {
    process.env.X402_PAY_TO = "0xabc";
    process.env.X402_NETWORK = "base-sepolia";
    expect(topUpHint()).toContain("/api/x402/topup");
  });
});

describe("buildRequirements", () => {
  beforeEach(() => {
    process.env.X402_PAY_TO = "0xTreasury";
    process.env.X402_NETWORK = "base-sepolia";
  });

  it("prices a $10 top-up at 10,000,000 atomic USDC (6 decimals)", () => {
    const req = buildRequirements({
      priceUsd: 10,
      resource: "https://app.example/api/x402/topup",
      description: "Top up 1000 Scalar credits",
    });
    expect(req.scheme).toBe("exact");
    expect(req.network).toBe("base-sepolia");
    expect(req.payTo).toBe("0xTreasury");
    expect(req.maxAmountRequired).toBe("10000000");
    expect(req.asset).toMatch(/^0x/);
    expect(req.resource).toBe("https://app.example/api/x402/topup");
    expect(req.maxTimeoutSeconds).toBeGreaterThan(0);
  });
});

describe("paymentRequiredBody", () => {
  it("wraps requirements in an x402 challenge", () => {
    process.env.X402_PAY_TO = "0xTreasury";
    process.env.X402_NETWORK = "base-sepolia";
    const req = buildRequirements({
      priceUsd: 1,
      resource: "https://app.example/api/x402/topup",
      description: "Top up",
    });
    const body = paymentRequiredBody(req);
    expect(body.x402Version).toBe(1);
    expect(body.accepts).toEqual([req]);
    expect(typeof body.error).toBe("string");
  });
});

describe("paymentRef", () => {
  it("derives a stable idempotency key from the authorization nonce", () => {
    const payload = { payload: { authorization: { nonce: "0xdeadbeef" } } } as never;
    expect(paymentRef(payload)).toBe("x402:0xdeadbeef");
  });

  it("returns null on a payload with no nonce so callers reject it", () => {
    // Security: a shared "unknown" ref would make two different malformed
    // payments collide on one idempotency key. Null forces a 400 upstream.
    expect(paymentRef({} as never)).toBeNull();
    expect(paymentRef({ payload: { authorization: {} } } as never)).toBeNull();
  });
});

describe("PLAN_USD", () => {
  it("prices every paid plan as a positive number", () => {
    for (const [plan, usd] of Object.entries(PLAN_USD)) {
      expect(usd, plan).toBeGreaterThan(0);
    }
  });
});

// The move from the x402 v1 package to @x402/core must not change a byte of
// what agents sign: same asset, EIP-712 domain and atomic amount per network.
describe("requirements match the x402 v1 wire format", () => {
  it.each([
    ["base", "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", "USD Coin"],
    ["base-sepolia", "0x036CbD53842c5426634e7929541eC2318f3dCF7e", "USDC"],
  ])("%s", (network, asset, name) => {
    process.env.X402_PAY_TO = "0xTreasury";
    process.env.X402_NETWORK = network;
    const req = buildRequirements({ priceUsd: 49, resource: "https://app.example/api/x402/subscribe", description: "Plan" });
    expect(req).toEqual({
      scheme: "exact",
      network,
      maxAmountRequired: "49000000",
      resource: "https://app.example/api/x402/subscribe",
      description: "Plan",
      mimeType: "application/json",
      payTo: "0xTreasury",
      maxTimeoutSeconds: 300,
      asset,
      extra: { name, version: "2" },
    });
  });

  it("prices cents exactly", () => {
    process.env.X402_PAY_TO = "0xTreasury";
    process.env.X402_NETWORK = "base-sepolia";
    expect(buildRequirements({ priceUsd: 0.07, resource: "r", description: "d" }).maxAmountRequired).toBe("70000");
    expect(buildRequirements({ priceUsd: 0.29, resource: "r", description: "d" }).maxAmountRequired).toBe("290000");
  });

  it("refuses a network it has no USDC for", () => {
    process.env.X402_PAY_TO = "0xTreasury";
    process.env.X402_NETWORK = "not-a-chain";
    expect(() => buildRequirements({ priceUsd: 1, resource: "r", description: "d" })).toThrow(/unsupported network/);
  });
});

describe("decodePaymentHeader", () => {
  const payload = {
    x402Version: 1,
    scheme: "exact",
    network: "base-sepolia",
    payload: { signature: "0xabc", authorization: { from: "0x1", to: "0x2", value: "10000", validAfter: "0", validBefore: "9", nonce: "0xfeed" } },
  };

  it("reads a v1 X-PAYMENT header", () => {
    const decoded = decodePaymentHeader(Buffer.from(JSON.stringify(payload)).toString("base64"));
    expect(decoded).toEqual(payload);
    expect(paymentRef(decoded!)).toBe("x402:0xfeed");
  });

  it("rejects garbage and v2 payloads", () => {
    expect(decodePaymentHeader("not base64 json")).toBeNull();
    expect(decodePaymentHeader(Buffer.from(JSON.stringify({ ...payload, x402Version: 2 })).toString("base64"))).toBeNull();
  });
});

describe("facilitator calls", () => {
  const req = () => {
    process.env.X402_PAY_TO = "0xTreasury";
    process.env.X402_NETWORK = "base-sepolia";
    return buildRequirements({ priceUsd: 1, resource: "r", description: "d" });
  };
  const payload = { x402Version: 1 as const, scheme: "exact", network: "base-sepolia", payload: {} };

  afterEach(() => vi.unstubAllGlobals());

  it("posts the v1 body to the public facilitator and maps a refusal to a reason", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ isValid: false, invalidReason: "insufficient_funds" }), { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await verifyPayment(payload, req())).toEqual({ ok: false, reason: "insufficient_funds" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://x402.org/facilitator/verify");
    const body = JSON.parse(init.body as string);
    expect(body.x402Version).toBe(1);
    expect(body.paymentRequirements.maxAmountRequired).toBe("1000000");
  });

  it("returns the transaction and a base64 X-PAYMENT-RESPONSE on settle", async () => {
    const settled = { success: true, transaction: "0xtx", network: "base-sepolia", payer: "0x1" };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(settled), { status: 200 })));
    const res = await settlePayment(payload, req());
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.transaction).toBe("0xtx");
    expect(JSON.parse(Buffer.from(res.responseHeader, "base64").toString())).toMatchObject(settled);
  });

  it("maps a settle refusal to a reason", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: false, errorReason: "invalid_nonce", transaction: "", network: "base-sepolia" }), { status: 400 })));
    expect(await settlePayment(payload, req())).toEqual({ ok: false, reason: "invalid_nonce" });
  });
});

describe("cdpFacilitatorConfig", () => {
  it("signs a JWT per call, scoped to its method and path", async () => {
    const { generateKeyPairSync } = await import("node:crypto");
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const config = cdpFacilitatorConfig("organizations/o/apiKeys/k", pem);
    expect(config.url).toBe("https://api.cdp.coinbase.com/platform/v2/x402");
    const headers = await config.createAuthHeaders!();
    const claims = (h: Record<string, string> | undefined) =>
      JSON.parse(Buffer.from(h!.Authorization.replace("Bearer ", "").split(".")[1], "base64url").toString());
    expect(claims(headers.verify).uris).toEqual(["POST api.cdp.coinbase.com/platform/v2/x402/verify"]);
    expect(claims(headers.settle).uris).toEqual(["POST api.cdp.coinbase.com/platform/v2/x402/settle"]);
    expect(claims(headers.supported).uris).toEqual(["GET api.cdp.coinbase.com/platform/v2/x402/supported"]);
  });
});
