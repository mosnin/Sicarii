// Plugin Markdown is the source for the app, public discovery and MCP.
// Check exact bytes so a client can pin the digest of a guide it trusts.
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (path) => readFile(resolve(root, path), "utf8");
const json = async (path) => JSON.parse(await read(path));
const check = process.argv.includes("--check");
const generated = ".well-known/agent-skills";
const catalog = await json("plugins/scalar/catalog.json");
const app = await json("public/.well-known/admetos-app.json");
const tools = new Set(app.mcp.tools.map((item) => item.name));
for (const core of ["search", "describe", "call", "approval"]) tools.add("admetos_" + core);
const entries = [];
const metadata = [];
const legacy = [];
const expected = new Set();

async function emit(path, content) {
  const file = resolve(root, path);
  if (check) {
    if ((await read(path).catch(() => null)) !== content)
      throw new Error(`Update ${path} with pnpm skills:sync.`);
  } else {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  }
}
const output = (path, data) => emit(path, JSON.stringify(data, null, 2) + "\n");

const firstChoice = new Set();
const mentions = new Map();
for (const { slug, group, terms, primary = [] } of catalog) {
  if (!/^scalar-[a-z]+(?:-[a-z]+)*$/.test(slug) || expected.has(slug))
    throw new Error("Invalid catalog slug " + slug);
  expected.add(slug);
  const raw = await read(`plugins/scalar/skills/${slug}/SKILL.md`);
  const match = /^---\nname: ([a-z-]+)\ndescription: ([^\n]+)\n---\n\n# ([^\n]+)\n\n/.exec(raw);
  if (
    !match ||
    match[1] !== slug ||
    match[2].length > 180 ||
    /[:#<>]/.test(match[2]) ||
    Buffer.byteLength(raw) > 3000 ||
    raw.includes("\r") ||
    !raw.endsWith("\n") ||
    /[\u2013\u2014]/.test(raw)
  )
    throw new Error("Invalid guide " + slug);
  const [, name, description, title] = match;
  const names = new Set();
  for (const [, ref] of raw.matchAll(/`([a-z]+_[a-z_]+)`/g)) {
    if (!tools.has(ref)) throw new Error(`Unknown tool ${ref} in ${slug}`);
    names.add(ref);
  }
  if (!names.size) throw new Error("Guide names no tools " + slug);
  const digest = "sha256:" + createHash("sha256").update(raw).digest("hex");
  entries.push({ name, description, type: "skill-md", url: `./${slug}/SKILL.md`, digest });
  if (!Array.isArray(primary)) throw new Error("Expected a primary tool list in " + slug);
  for (const name of primary) {
    if (!names.has(name) || firstChoice.has(name))
      throw new Error("Duplicate or unreferenced primary tool " + name + " in " + slug);
    firstChoice.add(name);
  }
  for (const name of names) mentions.set(name, (mentions.get(name) ?? 0) + 1);
  metadata.push({ slug, name: title, group, terms, primary, tools: [...names] });
  legacy.push({ name, description, files: ["SKILL.md"] });
  await emit(`public/${generated}/${slug}/SKILL.md`, raw);
}
for (const [name, count] of mentions) {
  if (count > 1 && !firstChoice.has(name))
    throw new Error("Choose one primary guide for " + name + " in plugins/scalar/catalog.json.");
}
await output(`public/${generated}/index.json`, {
  $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
  skills: entries,
});
await output("public/.well-known/skills/index.json", { skills: legacy });
await output("src/lib/skill-index.json", metadata);

for (const path of ["plugins/scalar/skills", "public/" + generated]) {
  for (const file of await readdir(resolve(root, path), { withFileTypes: true })) {
    if (file.isDirectory() && !expected.has(file.name))
      throw new Error(`Unlisted guide at ${path}/${file.name}`);
  }
}
console.log(`${check ? "Verified" : "Synced"} ${entries.length} Scalar skills.`);
