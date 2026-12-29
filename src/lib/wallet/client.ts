import { z } from "zod";
import { previewAccess } from "@/lib/deployment";
import { OpError } from "@/lib/op-error";
import {
  BILLING_AUDIENCE,
  machineToken,
  timedFetch,
  TokenCache,
  tokenKey,
  usable,
  type BusConfig,
  type BusDeps,
} from "@/lib/admetos/bus";

// Admetos ADR 0017. A legacy Scalar unit is a cent. Keep sub-cent remainders
// in the shared wallet. A display conversion must never update the ledger.
export const unit = 10_000;
export const platformUnit = 1_000;
export const micros = z.number().int().nonnegative().max(1_000_000_000_000_000);
export const positiveMicros = micros.positive();
export const asMicros = (units: number) => micros.parse(z.number().int().nonnegative().parse(units) * unit);
export const holdId = z.string().regex(/^hld_[A-Za-z0-9]{24}$/);
export const ledgerId = z.string().regex(/^led_[A-Za-z0-9]{24}$/);
const short = z.string().min(1).max(200);
const challenge = z
  .object({
    x402Version: z.literal(1),
    error: short.optional(),
    accepts: z
      .array(
        z
          .object({
            scheme: z.literal("exact"),
            network: short,
            resource: z.string().url().max(2048),
            maxAmountRequired: z.string().regex(/^[1-9][0-9]{0,18}$/),
            description: short,
            mimeType: z.literal("application/json"),
            payTo: short,
            maxTimeoutSeconds: z.number().int().positive(),
            asset: short,
            extra: z
              .object({
                name: short,
                version: short,
                decimals: z.literal(6),
                credits: z.number().int().positive().max(1_000_000_000_000),
                orgId: short,
                intentId: z.string().regex(/^tpi_[A-Za-z0-9]{24}$/),
                displayAmount: short,
              })
              .strict(),
          })
          .strict(),
      )
      .length(1),
  })
  .strict();
export function validateChallenge(raw: unknown, orgId: string, url: string, credits: number) {
  const parsed = challenge.safeParse(raw);
  if (!parsed.success) throw invalid();
  const payment = parsed.data.accepts[0];
  if (
    payment.extra.credits !== credits ||
    payment.extra.orgId !== orgId ||
    payment.maxAmountRequired !== String(credits * platformUnit) ||
    payment.resource !== url + "/v1/x402/" + payment.extra.intentId
  )
    throw invalid();
  return parsed.data;
}

export type WalletTarget = { orgId: string; issuer: string };
export type Config = { url: string; token: BusConfig };
export function configuration(env: Record<string, string | undefined> = process.env): Config | null {
  const url = env.ADMETOS_BILLING_URL?.trim().replace(/\/+$/, "");
  const issuer = env.ADMETOS_ISSUER?.trim().replace(/\/+$/, "");
  const clientId = env.ADMETOS_CLIENT_ID?.trim();
  const clientSecret = env.ADMETOS_CLIENT_SECRET?.trim();
  if (!url || !issuer || !clientId || !clientSecret || !usable(url) || !usable(issuer)) return null;
  if (!previewAccess(env, url)) return null;
  if (new URL(url).origin !== url || new URL(issuer).origin !== issuer) return null;
  return { url, token: { issuer, clientId, clientSecret, eventsUrl: "" } };
}

// Preserve a verified platform funding challenge for the authenticated caller.
// Never put the response, token or payment instructions in logs or receipts.
export class BillingError extends OpError {
  constructor(
    message: string,
    status: number,
    readonly known = false,
    readonly payment?: unknown,
  ) {
    super(message, status, "admetos");
  }
}
export const invalid = () =>
  new BillingError(
    "Admetos did not confirm a matching wallet receipt. Check the operation before retrying.",
    502,
  );
const unavailable = () =>
  new BillingError("Admetos billing is unavailable. Check the receipt before starting more paid work.", 503);
const sharedCache = new TokenCache();
const defaultDeps = (): BusDeps => ({ cache: sharedCache, now: Date.now, fetch: globalThis.fetch });
const shortfall = z.object({
  error: z.literal("insufficient_funds"),
  message: short,
  shortfallMicros: positiveMicros,
});
function refused(status: number, body: unknown, target: WalletTarget, url: string) {
  if (status === 402) {
    const detail = shortfall.safeParse(body);
    if (!detail.success) return invalid();
    const { shortfallMicros } = detail.data;
    const rest = { ...(body as Record<string, unknown>) };
    delete rest.message;
    delete rest.shortfallMicros;
    try {
      const pay =
        rest.x402Version !== undefined
          ? validateChallenge(
              rest,
              target.orgId,
              url,
              Math.max(1000, Math.ceil(shortfallMicros / platformUnit)),
            )
          : {};
      return new BillingError("The Admetos workspace wallet cannot cover this operation.", 402, true, {
        ...pay,
        ...detail.data,
      });
    } catch {
      return invalid();
    }
  }
  const reason = z.object({ error: short }).safeParse(body);
  if (
    status === 403 &&
    reason.success &&
    ["budget_exceeded", "over_per_action_cap"].includes(reason.data.error)
  )
    return new BillingError(
      "Admetos declined the hold. Check the workspace, product and agent limits.",
      403,
      true,
    );
  if (status === 401 || status === 403)
    return new BillingError("Admetos billing access is disabled for this workspace.", 403, true);
  if (status === 429)
    return new BillingError("Admetos is busy. Wait before requesting another hold.", 429, true);
  if (status === 409) return new BillingError("Check the existing Admetos receipt before continuing.", 409);
  return unavailable();
}

export function billing(target: WalletTarget, cfg = configuration(), deps = defaultDeps()) {
  if (!cfg || cfg.token.issuer !== target.issuer || !target.orgId)
    throw new BillingError("Connect this workspace to Admetos billing first.", 503, true);
  const { url, token } = cfg;
  async function request(
    scope: "wallet:read" | "wallet:charge",
    path: string,
    body?: object,
  ): Promise<unknown> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const auth = await machineToken(token, target.orgId, scope, deps, BILLING_AUDIENCE);
      if (!auth.ok)
        throw new BillingError(
          auth.outcome.kind === "retry"
            ? "Admetos Accounts is unavailable."
            : "Check the Admetos wallet grant.",
          auth.outcome.kind === "retry" ? 503 : 403,
          true,
        );
      let response: Response;
      let json: unknown;
      try {
        response = await timedFetch(
          deps.fetch,
          url + "/v1/" + path,
          {
            method: body === undefined ? "GET" : "POST",
            headers: {
              authorization: "Bearer " + auth.token,
              accept: "application/json",
              ...(body !== undefined ? { "content-type": "application/json" } : {}),
            },
            redirect: "error",
            cache: "no-store",
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          },
          10_000,
          "billing",
        );
        json = await response.json().catch(() => null);
      } catch {
        throw unavailable();
      }
      if (response.status === 401 && attempt === 0) {
        deps.cache.evict(tokenKey(token, target.orgId, scope, BILLING_AUDIENCE));
        continue;
      }
      if (!response.ok) throw refused(response.status, json, target, url);
      return json;
    }
    throw unavailable();
  }
  return {
    url,
    read: () => request("wallet:read", "wallet"),
    hold: (body: object) => request("wallet:charge", "holds", body),
    inspect: (id: string) => request("wallet:charge", "holds/" + holdId.parse(id)),
    capture: (id: string, body: object) =>
      request("wallet:charge", "holds/" + holdId.parse(id) + "/capture", body),
    release: (id: string) => request("wallet:charge", "holds/" + holdId.parse(id) + "/release", {}),
    importBalance: (body: object) => request("wallet:charge", "imports", body),
    challenge: async (credits: number) => {
      const value = z.number().int().min(1).max(1_000_000).parse(credits);
      const body = await request("wallet:read", "challenges", { credits: value });
      return validateChallenge((body as { challenge?: unknown } | null)?.challenge, target.orgId, url, value);
    },
  };
}
export type BillingClient = ReturnType<typeof billing>;
