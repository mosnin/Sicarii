import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

const file = (name: string) => readFileSync(name, "utf8");
const source = file("vendor/admetos/tokens.css");
const [base, other] = source.split(":root.dark {");
const properties = (css: string) =>
  new Map(Array.from(css.matchAll(/--ads-([\w-]+): ([^;]+);/g), (m) => [m[1], m[2]] as const));
const light = properties(base);
const dark = new Map([...light, ...properties(other)]);

function luminance(color: string | undefined) {
  const match = /^rgb\((\d+) (\d+) (\d+) \/ 1\)$/.exec(color ?? "");
  if (!match) throw Error("Expected an opaque sRGB value");
  return match.slice(1).reduce((L, value, i) => {
    const v = Number(value) / 255;
    return L + [0.2126, 0.7152, 0.0722][i] * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  }, 0);
}
describe("Signed Scalar token contract", () => {
  it("pins the generated file and resolves the alias, control and workbook roles", () => {
    expect(light.size).toBe(72);
    expect(dark.size).toBe(light.size);
    expect(source).not.toMatch(/url\(|@import/i);
    const revision = file("scripts/sync-admetos-tokens.mjs").match(/const commit = "([a-f0-9]{40})"/)?.[1];
    expect(source).toContain("Compact, accessible, " + revision);
    for (const name of [
      "app/workspace-theme.css",
      "components/ui/button.tsx",
      "components/ui/input.tsx",
      "components/ui/textarea.tsx",
      "components/ui/choice.module.css",
      "app/(dashboard)/crm/research/workbook.module.css",
    ]) {
      for (const match of file("src/" + name).matchAll(/(?:var\(|duration-\()--ads-([\w-]+)/g)) {
        expect(light.has(match[1]), name + ": " + match[1]).toBe(true);
      }
    }
    const entry = file("src/app/globals.css");
    expect(entry).toContain('@import "../../vendor/admetos/tokens.css";');
    expect(entry).toContain('@import "./workspace-theme.css";');
  });
  for (const [mode, palette] of [
    ["light", light],
    ["dark", dark],
  ] as const) {
    it("maintains text, action, field and focus contrast in " + mode, () => {
      const check = (front: string, back: string, min = 4.5) => {
        const a = luminance(palette.get(front)),
          b = luminance(palette.get(back));
        expect(
          (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
          front + " on " + back,
        ).toBeGreaterThanOrEqual(min);
      };
      check("action-foreground", "action-background");
      check("action-foreground", "action-hover");
      check("content-selected", "color-selection-selected");
      for (const layer of ["surface-canvas", "surface-panel", "surface-raised", "surface-overlay"]) {
        for (const role of [
          "content-primary",
          "content-muted",
          "content-supporting",
          "status-positive-ink",
          "status-negative-ink",
          "color-activity-information",
          "color-activity-attention",
          "color-activity-danger",
        ])
          check(role, layer);
        check("focus-color", layer, 3);
        check("border-default", layer, 3);
      }
    });
  }
});
