// x402 agent-native payments. A connected agent can pay in USDC over HTTP to
// top up usage credits or buy a plan, using the x402 protocol: the first call
// gets HTTP 402 with payment requirements, the agent's x402 client signs a USDC
// authorization and retries with an X-PAYMENT header, and we verify + settle
// through a facilitator before granting anything.
//
// Env-gated exactly like Stripe: without X402_PAY_TO this is "not configured"
// and callers return 501. Pricing stays in lockstep with the credit meter
// (1 credit = $0.01), so paying as you go costs the same as a plan's credits.
//
// Mainnet ("base") settles real USDC through the Coinbase CDP facilitator and
// needs CDP_API_KEY_ID + CDP_API_KEY_SECRET. A testnet ("base-sepolia") uses
// the public facilitator and test USDC, so nothing moves real money until the
// founder sets X402_NETWORK=base and the CDP keys. Test USDC is free, and the
// credits and plans it buys are real, so a production build refuses a testnet
// (payments read as not configured) unless X402_ALLOW_TESTNET=1 says so.

// The wire protocol stays x402 v1 (what deployed agent clients speak). The
// types, schemas and facilitator client come from @x402/core, which carries v1
// alongside v2; USDC per network comes from @x402/evm.
import { HTTPFacilitatorClient, encodePaymentResponseHeader, type FacilitatorConfig } from "@x402/core/http";
import type { PaymentPayload as PaymentPayloadV2, PaymentRequirements as PaymentRequirementsV2 } from "@x402/core/types";
import { PaymentPayloadV1Schema, type PaymentPayloadV1, type PaymentRequirementsV1 } from "@x402/core/schemas";
import { safeBase64Decode } from "@x402/core/utils";
import { getDefaultAsset } from "@x402/evm";
import { getEvmChainIdV1 } from "@x402/evm/v1";

export type PaymentPayload = PaymentPayloadV1;
export type PaymentRequirements = PaymentRequirementsV1;
type Network = string;

// 1 credit = $0.01. Keep this in lockstep with src/lib/credits.ts.
export const USD_PER_CREDIT = 0.01;

// The x402 protocol version this server speaks (x402 v1.x payloads).
const X402_VERSION = 1;

export function x402Network(): Network {
  return (process.env.X402_NETWORK as Network) || "base";
}

export function isMainnet(): boolean {
  return x402Network() === "base";
}

function payTo(): string | undefined {
  return process.env.X402_PAY_TO?.trim() || undefined;
}

/**
 * True when x402 is ready to take payments. Mainnet additionally needs the CDP
 * facilitator credentials, since real USDC can only be settled through it.
 */
export function isX402Configured(): boolean {
  if (!payTo()) return false;
  if (isMainnet()) {
    return Boolean(process.env.CDP_API_KEY_ID && process.env.CDP_API_KEY_SECRET);
  }
  return testnetAllowed(process.env);
}

/** A testnet pays in free test USDC: fine anywhere but production, and there only when asked for by name. */
export function testnetAllowed(env: Record<string, string | undefined>): boolean {
  return env.NODE_ENV !== "production" || env.X402_ALLOW_TESTNET?.trim() === "1";
}

// A one-line pointer surfaced on out-of-credits errors so a connected agent
// knows it can pay its own way instead of stalling. Null when x402 is off.
export function topUpHint(): string | null {
  if (!isX402Configured()) return null;
  return "You can pay to continue: POST /api/x402/topup with an x402 payment client (USDC over HTTP 402).";
}

// The Coinbase CDP facilitator. Every call carries a short-lived JWT signed
// with the CDP API key, scoped to the one method and path it authorizes.
const CDP_HOST = "api.cdp.coinbase.com";
const CDP_ROUTE = "/platform/v2/x402";

/** Builds the CDP facilitator config; exported for tests. */
export function cdpFacilitatorConfig(apiKeyId: string, apiKeySecret: string): FacilitatorConfig {
  const bearer = async (method: "GET" | "POST", path: string) => {
    const { generateJwt } = await import("@coinbase/cdp-sdk/auth");
    const jwt = await generateJwt({ apiKeyId, apiKeySecret, requestMethod: method, requestHost: CDP_HOST, requestPath: `${CDP_ROUTE}/${path}` });
    return { Authorization: `Bearer ${jwt}` };
  };
  return {
    url: `https://${CDP_HOST}${CDP_ROUTE}`,
    createAuthHeaders: async () => ({
      verify: await bearer("POST", "verify"),
      settle: await bearer("POST", "settle"),
      supported: await bearer("GET", "supported"),
    }),
  };
}

// Testnet uses the public facilitator (default config); mainnet uses the
// Coinbase CDP facilitator, whose SDK is only loaded when settlement is real.
function facilitator(): HTTPFacilitatorClient {
  if (!isMainnet()) return new HTTPFacilitatorClient();
  return new HTTPFacilitatorClient(
    cdpFacilitatorConfig(process.env.CDP_API_KEY_ID ?? "", process.env.CDP_API_KEY_SECRET ?? ""),
  );
}

// The facilitator answers a refused verify or settle with a non-2xx status;
// @x402/core raises that as VerifyError / SettleError carrying the reason.
function refusal(e: unknown, field: "invalidReason" | "errorReason"): string | null {
  const reason = (e as Record<string, unknown> | null)?.[field];
  return typeof reason === "string" && reason ? reason : null;
}

/** USDC on the configured network, as v1 requirements name it. */
function usdc(network: Network) {
  let asset;
  try {
    asset = getDefaultAsset(`eip155:${getEvmChainIdV1(network as Parameters<typeof getEvmChainIdV1>[0])}`);
  } catch {
    throw new Error(`x402 price error: unsupported network ${network}`);
  }
  return { address: asset.asset, decimals: asset.decimals, eip712: { name: asset.name, version: asset.version } };
}

/**
 * Build the payment requirements for a fixed-price action. `priceUsd` is a
 * plain dollar amount (e.g. 10 for ten dollars); it is converted to the atomic
 * USDC amount and asset for the configured network.
 */
export function buildRequirements(opts: {
  priceUsd: number;
  resource: string;
  description: string;
}): PaymentRequirements {
  const network = x402Network();
  const asset = usdc(network);
  // Whole cents in, atomic units out, in integers: no float rounding near money.
  const cents = Math.round(opts.priceUsd * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0) {
    throw new Error(`x402 price error: invalid price ${opts.priceUsd}`);
  }
  // Exact while cents * 10^(decimals - 2) stays under 2^53 (above $900 billion for USDC).
  const maxAmountRequired = String(cents * 10 ** (asset.decimals - 2));
  return {
    scheme: "exact",
    network,
    maxAmountRequired,
    resource: opts.resource,
    description: opts.description,
    mimeType: "application/json",
    payTo: payTo()!,
    maxTimeoutSeconds: 300,
    asset: asset.address,
    extra: asset.eip712,
  };
}

/** The 402 challenge body an x402 client reads to construct its payment. */
export function paymentRequiredBody(
  requirements: PaymentRequirements,
  error = "Payment required. Retry with an X-PAYMENT header.",
) {
  return { x402Version: X402_VERSION, error, accepts: [requirements] };
}

/** Decode and validate the X-PAYMENT header, or null if absent/malformed. */
export function readPayment(req: Request): PaymentPayload | null {
  const header = req.headers.get("X-PAYMENT");
  return header ? decodePaymentHeader(header) : null;
}

/** Decode a raw base64 X-PAYMENT string (e.g. passed as an MCP tool param) into
 *  a payment payload, or null if absent/malformed. */
export function decodePaymentHeader(header: string): PaymentPayload | null {
  if (!header) return null;
  try {
    return PaymentPayloadV1Schema.parse(JSON.parse(safeBase64Decode(header)));
  } catch {
    return null;
  }
}

/** Canonical resource URL for an x402-priced action, kept identical to the HTTP
 *  routes so a payment signed against an MCP quote and one signed against the
 *  HTTP endpoint are interchangeable: the same on-chain nonce settles either
 *  way, so a cross-transport replay is caught by alreadyCredited. */
export function resourceUrl(path: string): string {
  const base =
    process.env.X402_RESOURCE_BASE?.replace(/\/$/, "") ||
    process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") ||
    "https://tryscalar.xyz";
  return base + path;
}

/**
 * A stable idempotency key for a payment. The exact-evm authorization nonce is
 * single-use on-chain, so it uniquely identifies one settlement and lets us
 * recognise a benign client retry without crediting twice. Returns null when the
 * nonce is absent (malformed payload) so callers can reject early rather than
 * colliding on a shared "unknown" key.
 */
export function paymentRef(payload: PaymentPayload): string | null {
  const inner = (payload as { payload?: { authorization?: { nonce?: string } } })
    .payload;
  const nonce = inner?.authorization?.nonce;
  if (!nonce) return null;
  return `x402:${nonce}`;
}

/** Off-chain validity check through the facilitator (cheap, no settlement). */
export async function verifyPayment(
  payload: PaymentPayload,
  requirements: PaymentRequirements,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const res = await facilitator().verify(payload as unknown as PaymentPayloadV2, requirements as unknown as PaymentRequirementsV2);
    return res.isValid ? { ok: true } : { ok: false, reason: res.invalidReason ?? "invalid_payment" };
  } catch (e) {
    const reason = refusal(e, "invalidReason");
    if (reason) return { ok: false, reason };
    throw e;
  }
}

/**
 * Grant credits/plan AFTER an on-chain settlement, safely. The USDC has already
 * moved and the nonce is spent, so a re-settle is impossible; if the off-chain
 * grant fails we must not silently lose it. This retries the grant a few times
 * (transient DB blips almost always clear), and on final failure emits a
 * structured CRITICAL "settled_but_uncredited" record carrying the on-chain tx
 * hash so the grant can be reconciled. The grant itself is idempotent on ref,
 * so retries never double-credit.
 */
export async function grantAfterSettle<T>(
  grant: () => Promise<T>,
  ctx: { transaction: string; userId: string; ref: string; amount: string },
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await grant();
    } catch (e) {
      lastErr = e;
      if (attempt < 3) await new Promise((r) => setTimeout(r, 150 * attempt));
    }
  }
  console.error(
    "[x402] CRITICAL settled_but_uncredited " +
      JSON.stringify({ ...ctx, error: String(lastErr) }),
  );
  throw lastErr;
}

/** Settle on-chain. Only one settlement of a given nonce can ever succeed. */
export async function settlePayment(
  payload: PaymentPayload,
  requirements: PaymentRequirements,
): Promise<
  | { ok: true; transaction: string; responseHeader: string }
  | { ok: false; reason: string }
> {
  let res;
  try {
    res = await facilitator().settle(payload as unknown as PaymentPayloadV2, requirements as unknown as PaymentRequirementsV2);
  } catch (e) {
    const reason = refusal(e, "errorReason");
    if (reason) return { ok: false, reason };
    throw e;
  }
  if (!res.success) return { ok: false, reason: res.errorReason ?? "settle_failed" };
  return {
    ok: true,
    transaction: res.transaction,
    responseHeader: encodePaymentResponseHeader(res),
  };
}
