// The icon guard in lint:arch (lint/architecture.mjs): every icon is a
// Jiggicon, and sparkle and lightning icons are banned in any icon set and as
// emoji. Each case copies the checker into a scratch git repo with one
// offending file and runs it, so a guard that stops failing is caught here.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const repo = join(__dirname, "..");
const scratch: string[] = [];

function lint(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "icon-guard-"));
  scratch.push(dir);
  mkdirSync(join(dir, "scripts"));
  mkdirSync(join(dir, "lint"));
  cpSync(join(repo, "scripts", "lint-arch.mjs"), join(dir, "scripts", "lint-arch.mjs"));
  cpSync(join(repo, "lint", "architecture.mjs"), join(dir, "lint", "architecture.mjs"));
  symlinkSync(join(repo, "node_modules"), join(dir, "node_modules"), "dir");
  writeFileSync(join(dir, "package.json"), "{}\n");
  writeFileSync(join(dir, ".gitignore"), "node_modules\n");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  execFileSync("git", ["init", "-q"], { cwd: dir });
  const run = spawnSync(process.execPath, ["scripts/lint-arch.mjs"], { cwd: dir, encoding: "utf8" });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

const from = (names: string, spec: string) => ["import { ", names, " } from ", JSON.stringify(spec), ";\n"].join("");

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("icon guard", { timeout: 60_000 }, () => {
  it("passes a Jiggicon import and a clean manifest", () => {
    const run = lint({
      "src/a.tsx": from("Check, Bot", "@/components/jiggicons") + "export const a = [Check, Bot];\n",
      "jiggicons.icons.json": JSON.stringify({ icons: ["check", "bot"] }),
    });
    expect(run.output).toContain("rules pass");
    expect(run.status).toBe(0);
  });

  it("fails on a lucide import", () => {
    const run = lint({ "src/a.tsx": from("Check", "lucide-react") + "export const a = Check;\n" });
    expect(run.status).toBe(1);
    expect(run.output).toContain("icons-are-jiggicons");
  });

  it("fails on react-icons and the other icon sets", () => {
    for (const spec of ["react-icons/si", "@tabler/icons-react", "@phosphor-icons/react", "@heroicons/react/24/outline", "@radix-ui/react-icons"]) {
      const run = lint({ "src/a.tsx": from("X", spec) + "export const a = X;\n" });
      expect(run.status, spec).toBe(1);
      expect(run.output).toContain("icons-are-jiggicons");
    }
  });

  it("fails on a Sparkles icon, even from the Jiggicons folder", () => {
    const run = lint({ "src/a.tsx": from("Sparkles", "@/components/jiggicons") + "export const a = Sparkles;\n" });
    expect(run.status).toBe(1);
    expect(run.output).toContain("no-sparkle-or-lightning-icons");
  });

  it("fails on a lightning icon renamed on import", () => {
    const run = lint({ "src/a.tsx": from("Flash as Fast", "jiggicons-react") + "export const a = Fast;\n" });
    expect(run.status).toBe(1);
    expect(run.output).toContain("no-sparkle-or-lightning-icons");
  });

  it("fails on a banned id in the icon manifest", () => {
    const run = lint({ "jiggicons.icons.json": JSON.stringify({ icons: ["check", "magic-wand"] }) });
    expect(run.status).toBe(1);
    expect(run.output).toContain("no-sparkle-or-lightning-icons");
  });

  it("fails on a sparkle emoji in a string", () => {
    const run = lint({ "src/a.tsx": `export const label = "Enrich ✨";\n` });
    expect(run.status).toBe(1);
    expect(run.output).toContain("no-sparkle-or-lightning-emoji");
  });

  it("fails on a lightning emoji in a string", () => {
    const run = lint({ "src/a.ts": `export const label = "Fast ⚡";\n` });
    expect(run.status).toBe(1);
    expect(run.output).toContain("no-sparkle-or-lightning-emoji");
  });
});
