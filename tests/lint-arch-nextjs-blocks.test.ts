// The dash rule in lint:arch (lint/architecture.mjs) skips the blocks `next dev` writes into AGENTS.md
// between `<!-- BEGIN:nextjs-<name> -->` and `<!-- END:nextjs-<name> -->`: Next re-adds them as it
// wrote them, so editing their dashes away would only be undone. Text outside a block is still checked.
// Each case runs the checker in a scratch git repo, as tests/icon-guard.test.ts does.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { withoutNextjsBlocks } from "../lint/architecture.mjs";

const repo = join(__dirname, "..");
const scratch: string[] = [];
const DASH = String.fromCharCode(0x2014);

function lint(agents: string) {
  const dir = mkdtempSync(join(tmpdir(), "nextjs-blocks-"));
  scratch.push(dir);
  mkdirSync(join(dir, "scripts"));
  mkdirSync(join(dir, "lint"));
  cpSync(join(repo, "scripts", "lint-arch.mjs"), join(dir, "scripts", "lint-arch.mjs"));
  cpSync(join(repo, "lint", "architecture.mjs"), join(dir, "lint", "architecture.mjs"));
  symlinkSync(join(repo, "node_modules"), join(dir, "node_modules"), "dir");
  writeFileSync(join(dir, "package.json"), "{}\n");
  writeFileSync(join(dir, ".gitignore"), "node_modules\n");
  writeFileSync(join(dir, "AGENTS.md"), agents);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  const run = spawnSync(process.execPath, ["scripts/lint-arch.mjs"], { cwd: dir, encoding: "utf8" });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

const block = (name: string, body: string) => `<!-- BEGIN:nextjs-${name} -->\n\n${body}\n\n<!-- END:nextjs-${name} -->\n`;

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("generated Next.js blocks", { timeout: 60_000 }, () => {
  it("blanks a block, keeping its length and lines", () => {
    const text = `a\n${block("agent-rules", `x ${DASH} y`)}b`;
    const out = withoutNextjsBlocks(text);
    expect(out).toHaveLength(text.length);
    expect(out.split("\n")).toHaveLength(text.split("\n").length);
    expect(out).not.toContain(DASH);
    expect(out.startsWith("a\n") && out.endsWith("b")).toBe(true);
  });

  it("passes a dash inside next's blocks", () => {
    const run = lint(`# Agents\n\n${block("agent-rules", `breaking changes ${DASH} read the docs`)}\n${block("agent-upgrade", "reminders")}`);
    expect(run.output).toContain("rules pass");
    expect(run.status).toBe(0);
  });

  it("still fails a dash outside them", () => {
    const run = lint(`# Agents ${DASH} rules\n\n${block("agent-rules", "fine")}`);
    expect(run.status).toBe(1);
    expect(run.output).toContain("no-em-or-en-dash");
  });

  it("checks an unclosed or mismatched block", () => {
    expect(lint(`<!-- BEGIN:nextjs-agent-rules -->\n${DASH}\n`).status).toBe(1);
    expect(lint(`<!-- BEGIN:nextjs-a -->\n${DASH}\n<!-- END:nextjs-b -->\n`).status).toBe(1);
  });
});
