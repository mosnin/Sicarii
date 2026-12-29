#!/usr/bin/env node
// Environment doctor: one command that reports exactly what's configured and
// what's missing across every optional-but-load-bearing integration, so
// closing the Reality Gate doesn't require guessing which of ~15 env vars is
// missing by reading scattered code and logs.
//
// Usage:
//   node scripts/doctor.mjs            # reads .env.local (if present) + process.env
//   pnpm run doctor
//
// This runs standalone via plain `node`, not through Next.js, so it does its
// own tiny .env.local parsing below (Next.js normally does this for you).
// The actual check logic lives in src/lib/env-doctor.ts and is imported
// directly - Node's built-in TypeScript support loads that file straight up
// since it only uses erasable syntax and a plain relative import path (no
// "@/..." alias, which only webpack/Next understands).

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { deploymentPlan, profileNames } from "../src/lib/deployment.ts";
import { runEnvDoctor, formatDoctorReport, rateLimitBackend } from "../src/lib/env-doctor.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

/** Tiny .env parser: KEY=value per line, '#' comments, optional quotes. No deps. */
function parseEnvFile(contents) {
  const out = {};
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    if (!key) continue;
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

function loadDotEnvLocal() {
  const envPath = path.join(repoRoot, ".env.local");
  if (!existsSync(envPath)) return;
  const parsed = parseEnvFile(readFileSync(envPath, "utf8"));
  for (const [key, value] of Object.entries(parsed)) {
    // Real process.env / platform env vars always win over .env.local.
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadDotEnvLocal();

const args = process.argv.slice(2);
if (args.length === 0) {
  // Preserve the full integration inventory and its original exit code.
  const report = runEnvDoctor(process.env);
  console.log(formatDoctorReport(report));
  process.exitCode = report.summary.missing > 0 || report.summary.partial > 0 ? 1 : 0;
} else {
  const params = args.filter((s) => s !== "--json");
  const profile = params[0]?.startsWith("--profile=") ? params[0].slice(10) : undefined;
  if (params.length !== 1 || args.length > 2 || !profileNames.includes(profile)) {
    console.error("Usage: pnpm run doctor --profile=<name> [--json]");
    console.error(profileNames.join(", "));
    process.exitCode = 2;
  } else {
    const env = { ...process.env, NODE_ENV: "production" };
    const app = JSON.parse(readFileSync(path.join(repoRoot, "public/.well-known/admetos-app.json"), "utf8"));
    const plan = deploymentPlan(env, rateLimitBackend(env), app.homepage);
    const result = plan.profiles[profile];
    const issues = plan.issues.filter((i) => result.missing.includes(i.id));
    if (args.includes("--json"))
      console.log(JSON.stringify({ profile, scope: "configuration", ...result, issues }));
    else {
      console.log("Scalar " + profile + " configuration. No service calls or permission checks.");
      for (const issue of issues) {
        console.log("  [CHECK] " + issue.id + " (" + issue.variables.join(", ") + ")");
        console.log("          " + issue.guidance);
      }
      console.log(
        result.configured
          ? "Configured. Verify the running deployment and workspace receipts."
          : "Configuration incomplete.",
      );
    }
    process.exitCode = result.configured ? 0 : 1;
  }
}
