import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, copyFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { expect, test } from "vitest";
import manifest from "../public/.well-known/admetos-app.json";

test("the deployment CLI isolates its configuration, honors environment precedence and returns machine-readable exits", () => {
  const root = mkdtempSync(join(tmpdir(), "scalar-doctor-"));
  try {
    for (const file of [
      "scripts/doctor.mjs",
      "src/lib/deployment.ts",
      "src/lib/env-doctor.ts",
      "public/.well-known/admetos-app.json",
    ]) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      copyFileSync(file, join(root, file));
    }
    writeFileSync(
      join(root, ".env.local"),
      [
        "ADMETOS_ISSUER=https://test.invalid",
        "ADMETOS_CLIENT_ID=test",
        "ADMETOS_CLIENT_SECRET=never-print-this",
        "NEXT_PUBLIC_APP_URL=https://wrong.invalid",
        "POSTGRES_PRISMA_URL=postgresql://local:private@fake.invalid/db?sslmode=verify-full",
      ].join("\n"),
    );
    const cli = (...args: string[]) =>
      spawnSync(process.execPath, ["--no-warnings", "scripts/doctor.mjs", ...args], {
        env: { NODE_ENV: "production", NEXT_PUBLIC_APP_URL: manifest.homepage },
        cwd: root,
        encoding: "utf8",
        timeout: 8000,
      });
    const ready = cli("--profile=workspace", "--json");
    expect(ready.status).toBe(0);
    expect(JSON.parse(ready.stdout)).toEqual({
      scope: "configuration",
      profile: "workspace",
      configured: true,
      missing: [],
      issues: [],
    });
    const blocked = cli("--json", "--profile=platform");
    expect(blocked.status).toBe(1);
    expect(JSON.parse(blocked.stdout).missing).toContain("jobs");
    expect(blocked.stderr + blocked.stdout).not.toMatch(/never-print|private|\.invalid/);
    const bad = cli("--profile=constructor");
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain("--profile=");
    expect(cli("--profile=live", "--json", "--json").status).toBe(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
