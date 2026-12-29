// Public health/env-doctor endpoint. Curl this after a deploy to see exactly
// what's configured and what's missing, without shell access to the server -
// the same report `pnpm run doctor` prints locally, sourced from the same
// src/lib/env-doctor.ts so the two can never drift apart.
//
// Deliberately public (no auth): it's meant to be curled by whoever is
// closing the Reality Gate. It NEVER returns secret values - only per-
// integration boolean status, the env var NAMES involved, and a short
// secret-free explanation. See src/lib/env-doctor.ts for the check logic.
import { NextResponse } from "next/server";
import { observed } from "@/lib/admetos/observability";
import { checkRateLimit, refusal } from "@/lib/rate-limit";
import app from "../../../../public/.well-known/admetos-app.json";
import { deploymentPlan } from "@/lib/deployment";
import { rateLimitBackend, runEnvDoctor } from "@/lib/env-doctor";

// Always compute fresh from live process.env - never statically cached.
export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return observed("scalar.health", () => health(req), null, 2);
}

async function health(req: Request) {
  const ip =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    req.headers.get("x-real-ip") ??
    "unknown";
  const rateLimit = await checkRateLimit(`health:${ip}`, 30, 60_000);
  if (!rateLimit.success) {
    return refusal(rateLimit, { message: "Too many requests" });
  }

  const report = runEnvDoctor(process.env);
  const ok = report.summary.missing === 0 && report.summary.partial === 0;

  // Preserve the inventory's original meaning for older monitors. Profiles
  // evaluate a production configuration, never the installation or delivery.
  const configuration = deploymentPlan(
    process.env,
    rateLimitBackend({ ...process.env, NODE_ENV: "production" }),
    app.homepage,
  ).profiles;

  return NextResponse.json(
    { ok, ...report, configuration },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
