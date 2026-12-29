import { z } from "zod";
import { observed } from "@/lib/admetos/observability";
import { OpError } from "@/lib/op-error";

// A registrar connection is scoped to a single Admetos-bound workspace.
// Never infer which account to bill from a domain, URL or request body.
export function registrarReady(workspaceId: string) {
  return Boolean(
    process.env.SCALAR_REGISTRAR_WORKSPACE === workspaceId &&
    process.env.SCALAR_REGISTRAR_ACCOUNT?.trim() &&
    process.env.SCALAR_REGISTRAR_TOKEN?.trim(),
  );
}

function account(workspaceId: string) {
  if (!registrarReady(workspaceId))
    throw new OpError("Registrar unavailable for this workspace. Use a domain you own.", 409);
  return process.env.SCALAR_REGISTRAR_ACCOUNT!.trim();
}

const unavailable = () =>
  new OpError(
    "Cloudflare did not confirm the request. Check the registration status before continuing.",
    409,
  );
async function registrar(
  workspaceId: string,
  path: string,
  body?: Record<string, unknown>,
): Promise<unknown> {
  const id = account(workspaceId);
  const url =
    "https://api.cloudflare.com/client/v4/accounts/" + encodeURIComponent(id) + "/registrar/" + path;
  try {
    const response = await observed(
      "scalar.integrations.registrar",
      () =>
        fetch(url, {
          method: body ? "POST" : "GET",
          headers: {
            Authorization: "Bearer " + process.env.SCALAR_REGISTRAR_TOKEN!.trim(),
            ...(body ? { "Content-Type": "application/json" } : {}),
            ...(path === "registrations" ? { Prefer: "respond-async" } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.timeout(12000),
        }),
      undefined,
      3,
    );
    if (!response.ok) throw unavailable();
    const data = await response.json();
    if (data?.success !== true || !data.result) throw unavailable();
    return data.result;
  } catch {
    throw unavailable();
  }
}

const offer = z.object({
  domains: z
    .array(
      z.object({
        name: z.string(),
        registrable: z.literal(true),
        tier: z.literal("standard"),
        pricing: z.object({
          currency: z.literal("USD"),
          registration_cost: z.string().regex(/^\d{1,3}(?:\.\d{1,2})?$/),
        }),
      }),
    )
    .length(1),
});
export const purchaseLimit = 10000;
export async function standardQuote(workspaceId: string, domain: string) {
  const result = offer.safeParse(await registrar(workspaceId, "domain-check", { domains: [domain] }));
  if (result.success && result.data.domains[0].name === domain) {
    const [whole, part = ""] = result.data.domains[0].pricing.registration_cost.split(".");
    const cents = Number(whole) * 100 + Number(part.padEnd(2, "0"));
    if (cents > 0 && cents <= purchaseLimit) return { domain, cents };
  }
  throw new OpError("No standard USD quote within the $100 registration limit.", 409);
}

const workflow = z.object({
  completed: z.boolean(),
  state: z.enum(["pending", "in_progress", "action_required", "blocked", "succeeded", "failed"]),
  context: z.object({
    domain_name: z.string(),
    registration: z
      .object({
        domain_name: z.string(),
        status: z.string(),
        auto_renew: z.boolean(),
        expires_at: z.string().datetime({ offset: true }),
      })
      .optional(),
  }),
});
export function registrationResult(domain: string, raw: unknown) {
  const parsed = workflow.safeParse(raw);
  if (!parsed.success) throw unavailable();
  const { state, completed, context } = parsed.data;
  if (context.domain_name !== domain || completed !== (state === "succeeded" || state === "failed"))
    throw unavailable();
  const registration = context.registration;
  if (registration && registration.domain_name !== domain) throw unavailable();
  if (state === "succeeded") {
    if (
      !registration ||
      registration.status !== "active" ||
      registration.auto_renew ||
      Date.parse(registration.expires_at) <= Date.now()
    )
      throw unavailable();
    return { state, expiresAt: new Date(registration.expires_at), autoRenew: false };
  }
  return { state, expiresAt: null, autoRenew: null };
}

// Check a fixed route for this account and exact domain. The provider's
// links and any masked registrant information stay outside our ledger.
export async function registrationStatus(workspaceId: string, domain: string) {
  const path = "registrations/" + encodeURIComponent(domain) + "/registration-status";
  return registrationResult(domain, await registrar(workspaceId, path));
}
export async function register(workspaceId: string, domain: string, cents: number) {
  return registrationResult(
    domain,
    await registrar(workspaceId, "registrations", {
      domain_name: domain,
      years: 1,
      auto_renew: false,
      privacy_mode: "redaction",
      acknowledgements: { fees: { currency: "USD", registration_fee: cents / 100 } },
    }),
  );
}

// Renewals happen in Cloudflare. Only read the current resource for an
// already confirmed purchase. Its settings may have changed since the order.
export async function currentRegistration(workspaceId: string, domain: string) {
  const raw = await registrar(workspaceId, "registrations/" + encodeURIComponent(domain));
  const parsed = z
    .object({
      domain_name: z.literal(domain),
      status: z.literal("active"),
      auto_renew: z.boolean(),
      created_at: z.string().datetime({ offset: true }),
      expires_at: z.string().datetime({ offset: true }),
    })
    .safeParse(raw);
  if (
    !parsed.success ||
    Date.parse(parsed.data.created_at) > Date.now() ||
    Date.parse(parsed.data.expires_at) <= Date.now()
  )
    throw unavailable();
  return {
    state: "succeeded" as const,
    expiresAt: new Date(parsed.data.expires_at),
    autoRenew: parsed.data.auto_renew,
  };
}
