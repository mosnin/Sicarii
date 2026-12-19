import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "..");

// A deploy installs exactly the versions pnpm-lock.yaml pins, the same as CI.
// Resolving afresh at deploy time ships whatever the registry serves that
// minute, which CI never tested and nobody reviewed.
describe("deploy install", () => {
  it("uses the lockfile on Vercel", () => {
    const vercel = JSON.parse(readFileSync(path.join(root, "vercel.json"), "utf8"));
    expect(vercel.installCommand).toMatch(/--frozen-lockfile/);
    expect(vercel.installCommand).not.toMatch(/--no-frozen-lockfile/);
  });

  it("tests the site before integration and preserves the review branch exclusion", () => {
    const config = JSON.parse(readFileSync(path.join(root, "vercel.json"), "utf8"));
    expect(config.git.deploymentEnabled["claude/*"]).toBe(false);
    expect(config.buildCommand).toMatch(/website ci .*website run build .*website test .*website run integrate .*SCALAR_ASTRO=1 pnpm build/);
  });

  it("uses the lockfile in CI", () => {
    const ci = readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");
    expect(ci).toContain("pnpm install --frozen-lockfile");
    expect(ci).not.toContain("--no-frozen-lockfile");
  });
});
