#!/usr/bin/env node
// Import the public semantic roles used by Scalar. The signed application
// keeps its own class-based theme switch. Only roles that change need a
// dark override. No font, runtime or build access to a private registry.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const commit = "52e236c80f67f16c048420946c698e085ddf2c21";
const hashes = {
  light: "1f9b9e98afc7496c8a4577c39709883ac1f455e17d0a73082b86883e4304a5ef",
  dark: "4af6df3b893b6ecc411336bcd94e2e5c09a9bb35efb0b909ea6233b8e1f9903a",
};
const selected = `font-body font-heading font-mono type-xs type-sm type-md type-lg type-xl type-display
space-0 space-1 space-2 space-3 space-4 space-6 space-8 space-12 space-16
radius-kit-inner radius-control radius-surface radius-review-inbox-row
border-width motion-fast motion-overlay motion-ease opacity-disabled
layer-overlay breakpoint-small breakpoint-medium size-control size-row
layout-gap button-height field-height focus-width shadow-overlay
action-background action-foreground action-hover focus-color
surface-canvas surface-panel surface-raised surface-overlay
content-primary content-supporting content-selected content-muted
border-default border-divider border-subtle border-overlay
status-positive-ink status-negative-ink status-warning-ink status-info-ink
color-activity-information color-activity-attention color-activity-danger
color-activity-edge color-selection-selected color-connection-muted
size-operations-dialog-width size-resource-width size-task-workspace-sidebar
size-report-sidebar-width size-kit-planning-list-height size-output-panel-width
size-company-score-stroke space-company-score-gap space-company-score-value-gap`.split(/\s+/);
const location = process.argv.slice(2).find((s) => !s.startsWith("--"));
if (!location) throw new Error("Provide the built admetos-design-system checkout.");
if (execFileSync("git", ["-C", location, "rev-parse", "HEAD"], { encoding: "utf8" }).trim() !== commit)
  throw new Error("Use the Admetos revision pinned in this script.");
const parse = (mode) => {
  const css = readFileSync(
    join(location, "packages", "tokens", "dist", "admetos-" + mode + "-compact.css"),
    "utf8",
  );
  if (createHash("sha256").update(css).digest("hex") !== hashes[mode])
    throw new Error("Rebuild the pinned Admetos token package.");
  const values = new Map([...css.matchAll(/^  --ads-([a-z0-9-]+): ([^;\n]+);$/gm)].map((m) => [m[1], m[2]]));
  return Object.fromEntries(
    selected.map((k) => {
      const v = values.get(k);
      if (!v || /[{}]|url\(|@import/i.test(v)) throw new Error("Check token " + k);
      return [k, v];
    }),
  );
};
const light = parse("light"),
  dark = parse("dark");
const render = (values, base = {}) =>
  Object.entries(values)
    .filter(([key, v]) => v !== base[key])
    .map(([key, v]) => "  --ads-" + key + ": " + v + ";")
    .join("\n");
const output = `/* Generated from mosnin/admetos-design-system @admetos/tokens
 * Compact, accessible, ${commit}
 * Refresh through scripts/sync-admetos-tokens.mjs.
 */
:root {
${render(light)}
}
:root.dark {
${render(dark, light)}
}
`;
const path = fileURLToPath(new URL("../vendor/admetos/tokens.css", import.meta.url));
if (process.argv.includes("--check")) {
  if (readFileSync(path, "utf8") !== output) throw new Error("Admetos token drift.");
} else {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, output);
}
console.log(selected.length + " Admetos roles from " + commit);
