#!/usr/bin/env node
// Builds the Jiggicons components this app uses from jiggicons.icons.json.
//
// Public repositories may not hold the paid Jiggicons drawings (they are licensed
// to the key holder), so the output folder is gitignored and rebuilt here:
//   - with JIGGICONS_LICENSE_KEY set (hosts, CI with the secret, a maintainer's
//     machine after `npx jiggicons login`), every icon is fetched with the CLI;
//   - without a key (a fork, a contributor, offline CI), free icons come from the
//     runtime package. Only use free Jiggicons and text controls in this build.
// Runs before dev, build, typecheck and test. Never prints the key.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const root = process.cwd();
const manifest = JSON.parse(readFileSync(join(root, "jiggicons.icons.json"), "utf8"));
const dir = resolve(root, manifest.dir ?? "src/components/jiggicons");
const runtime = manifest.runtime ?? "jiggicons-react";
const variants = manifest.variants ?? ["outline", "solid"];
const ids = [...new Set(manifest.icons)].sort();
const pascal = (id) =>
  id
    .split("-")
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join("");
const ext = manifest.typescript === false ? "js" : "tsx";

const require = createRequire(join(root, "package.json"));
const free = new Set();
try {
  const data = require("jiggicons/icons.json");
  for (const icon of Array.isArray(data) ? data : (data.icons ?? [])) free.add(icon.id);
} catch {
  // The runtime is not installed yet: every icon is treated as paid.
}

const storedKey = () => {
  const path = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "jiggicons", "config.json");
  try {
    return Boolean(JSON.parse(readFileSync(path, "utf8")).key);
  } catch {
    return false;
  }
};
const licensed = Boolean(process.env.JIGGICONS_LICENSE_KEY?.trim()) || storedKey();
const stamp = join(dir, ".jiggicons-stamp");
const wanted = JSON.stringify({ ids, variants, runtime, licensed, fallback: 3 });
if (existsSync(stamp) && readFileSync(stamp, "utf8") === wanted) process.exit(0);

rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });

if (licensed) {
  const bin = join(dirname(require.resolve("jiggicons/package.json")), "bin", "jiggicons.js");
  execFileSync(
    process.execPath,
    [
      bin,
      "add",
      ...ids,
      "--dir",
      dir,
      "--variants",
      variants.join(","),
      "--overwrite",
      "--format",
      manifest.format ?? "react",
    ],
    { stdio: ["ignore", "ignore", "inherit"], env: { NODE_USE_ENV_PROXY: "1", ...process.env } },
  );
} else {
  // A short text control is better than an ambiguous image. Typographic
  // controls keep the same size, title and action cue as the surrounding UI.
  // All drawings, motions and sounds still come from the official runtime.
  const alternatives = {
    agents: "bot",
    beaker: "calculator",
    binoculars: "glasses",
    "book-open": "book",
    box: "cube",
    "calendar-clock": "calendar",
    call: "headset",
    clipboard: "receipt",
    commit: "saved",
    container: "cube",
    copy: "receipt",
    cpu: "laptop",
    "data-bar-vertical": "calculator",
    database: "folder",
    delete: "eraser",
    desktop: "laptop",
    diagram: "map",
    document: "receipt",
    "document-search": "glasses",
    "document-text": "receipt",
    edit: "feather",
    "eye-off": "lock",
    gauge: "clock",
    hammer: "puzzle-piece",
    link: "anchor",
    location: "pin",
    "mail-inbox": "mail",
    "mail-multiple": "mail",
    network: "globe",
    news: "book",
    people: "handshake",
    "person-search": "glasses",
    "plug-connected": "puzzle-piece",
    radar: "globe",
    search: "glasses",
    settings: "toggle-left",
    target: "pin",
    timer: "clock",
  };
  const captions = {
    add: "+",
    "arrow-enter-left": "↵",
    "arrow-left": "←",
    "arrow-right": "→",
    "arrow-sync": "↻",
    "arrow-trending": "↗",
    "arrow-up-right": "↗",
    checkmark: "✓",
    "checkmark-circle": "✓",
    "chevron-down": "⌄",
    "chevron-left": "‹",
    "chevron-right": "›",
    "chevron-up-down": "↕",
    code: "</>",
    cursor: "I",
    dismiss: "×",
    "error-circle": "!",
    grid: "#",
    info: "i",
    more: "…",
    "more-vertical": "⋮",
    navigation: "≡",
    open: "↗",
    "panel-left": "›",
    "panel-left-contract": "‹",
    pause: "II",
    "person-add": "+",
    "re-order-dots-vertical": "≡",
    "spinner-arc": "↻",
    square: "■",
    subtract: "−",
    "thumb-dislike": "−",
    "thumb-like": "+",
    warning: "!",
    "weather-sunny": "Aa",
  };
  const lines = [
    '"use client";',
    "/* eslint-disable */",
    `import * as Free from "${runtime}";`,
    'import { forwardRef, useRef, useImperativeHandle } from "react";',
    `import type { JiggiconComponent, JiggiconProps, JiggiconHandle } from "${runtime}";`,
    "",
    "function caption(label: string): JiggiconComponent {",
    "  const Text = forwardRef<JiggiconHandle,JiggiconProps>(function Text({ size = 24, title, animate, sound, onPlay, variant, volume, ...rest }, ref) {",
    "    const element = useRef<SVGSVGElement>(null);",
    "    useImperativeHandle(ref,()=>({ play(){onPlay?.()},stop(){},get element(){return element.current;} }),[onPlay]);",
    "    return (",
    '      <svg ref={element} width={size} height={size} viewBox="0 0 24 24" data-control-text={label} aria-hidden={title ? undefined : true} aria-label={title} role={title ? "img" : undefined} {...rest}>',
    '        <text x="12" y="12.5" textAnchor="middle" dominantBaseline="central" fontFamily="system-ui,sans-serif" fontSize={label.length > 1 ? 13 : 21} fontWeight="500" fill="currentColor">{label}</text>',
    "      </svg>",
    "    );",
    "  });",
    "  return Object.assign(Text,{icon:Free.Saved.icon});",
    "}",
    "",
  ];
  for (const id of ids) {
    const name = pascal(id);
    const source = free.has(id) ? id : alternatives[id];
    if (source && !free.has(source)) throw Error("Unavailable free Jiggicon for " + id);
    if (!source && !captions[id]) throw Error("Choose a free Jiggicon or text control for " + id);
    lines.push(
      `export const ${name}: JiggiconComponent = ${source ? "Free." + pascal(source) : "caption(" + JSON.stringify(captions[id]) + ")"};`,
    );
  }
  writeFileSync(join(dir, `index.${ext}`), lines.join("\n") + "\n");
}
writeFileSync(stamp, wanted);
console.log(`jiggicons: ${ids.length} icons (${licensed ? "licensed" : "free icons and text"})`);
